var SheetService = (function () {
  const SHEET_NAME = '予約一覧';
  const HEADERS = ['ID', 'ステータス', '予約日時', '人数', 'スペース', '飲み放題', 'ご利用履歴', '氏名（カタカナ）', '電話番号', 'メールアドレス', '備考', 'LINE UserId', '登録日時', 'カレンダーイベントID', 'スタッフメモ'];
  const DAILY_CAPACITY = 40; // 1日あたりの合計人数の上限（スペース合算、目安表示用）

  function getSheet_() {
    const spreadsheetId = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
    const ss = SpreadsheetApp.openById(spreadsheetId);
    let sheet = ss.getSheetByName(SHEET_NAME);
    if (!sheet) {
      sheet = ss.insertSheet(SHEET_NAME);
    }
    if (sheet.getLastRow() === 0) {
      sheet.appendRow(HEADERS);
    } else {
      const currentHeaders = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
      const headersMatch = HEADERS.length === currentHeaders.length &&
        HEADERS.every((h, i) => h === currentHeaders[i]);
      if (!headersMatch) {
        sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
      }
    }
    return sheet;
  }

  function findRowById_(sheet, id) {
    const values = sheet.getDataRange().getValues();
    for (let i = 1; i < values.length; i++) {
      if (values[i][0] === id) {
        return { rowIndex: i + 1, headers: values[0], row: values[i] };
      }
    }
    return null;
  }

  function rowToObject_(headers, row) {
    const obj = {};
    headers.forEach((header, i) => {
      obj[header] = row[i];
    });
    return obj;
  }

  // 先頭が=+-@のときスプレッドシート上で数式扱いされるのを防ぐ（外部入力を書き込む前に必ず通す）
  // また電話番号のように先頭が0の数字列は、数値扱いされると0が消えてしまうため合わせて保護する
  function sanitizeCell_(value) {
    if (typeof value !== 'string') return value;
    if (/^[=+\-@\t\r]/.test(value) || /^0\d/.test(value)) {
      return `'${value}`;
    }
    return value;
  }

  function addProvisionalReservation(data) {
    try {
      const sheet = getSheet_();
      const id = Utilities.getUuid();
      sheet.appendRow([
        id,
        '仮予約',
        sanitizeCell_(data.datetime || ''),
        sanitizeCell_(data.headcount || ''),
        sanitizeCell_(data.space || ''),
        sanitizeCell_(data.drink || ''),
        sanitizeCell_(data.usageHistory || ''),
        sanitizeCell_(data.name || ''),
        sanitizeCell_(data.phone || ''),
        sanitizeCell_(data.email || ''),
        sanitizeCell_(data.note || ''),
        sanitizeCell_(data.userId || ''),
        new Date(),
        '', // カレンダーイベントID（確定時にセットされる）
        sanitizeCell_(data.staffMemo || '') // スタッフメモ（社内向け。お客様には送らない）
      ]);
      return id;
    } catch (err) {
      console.error('SheetService.addProvisionalReservation failed', err);
      throw err;
    }
  }

  function getReservationById(id) {
    try {
      const sheet = getSheet_();
      const found = findRowById_(sheet, id);
      return found ? rowToObject_(found.headers, found.row) : null;
    } catch (err) {
      console.error('SheetService.getReservationById failed', err);
      throw err;
    }
  }

  function updateReservation(id, updates) {
    try {
      const sheet = getSheet_();
      const found = findRowById_(sheet, id);
      if (!found) {
        throw new Error(`予約ID ${id} が見つかりません`);
      }
      Object.keys(updates).forEach((key) => {
        const col = HEADERS.indexOf(key);
        if (col === -1) return;
        sheet.getRange(found.rowIndex, col + 1).setValue(sanitizeCell_(updates[key]));
      });
    } catch (err) {
      console.error('SheetService.updateReservation failed', err);
      throw err;
    }
  }

  function formatDateOnly_(value) {
    if (!value) return '';
    const date = value instanceof Date ? value : new Date(value);
    if (isNaN(date.getTime())) return '';
    return Utilities.formatDate(date, 'Asia/Tokyo', 'yyyy-MM-dd');
  }

  function getConfirmedReservationsForDate(dateStr) {
    try {
      const sheet = getSheet_();
      const values = sheet.getDataRange().getValues();
      const headers = values[0];
      const results = [];
      for (let i = 1; i < values.length; i++) {
        const obj = rowToObject_(headers, values[i]);
        if (obj['ステータス'] !== '確定') continue;
        if (formatDateOnly_(obj['予約日時']) === dateStr) {
          results.push(obj);
        }
      }
      return results;
    } catch (err) {
      console.error('SheetService.getConfirmedReservationsForDate failed', err);
      throw err;
    }
  }

  function getAvailability(daysAhead) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const bookedHeadcount = {};
    const charterStarts = {}; // 'yyyy-MM-dd' → 確定済みのラウンジ貸切の開始時刻（0時からの分数）の配列
    try {
      const sheet = getSheet_();
      const values = sheet.getDataRange().getValues();
      const headers = values[0];
      for (let i = 1; i < values.length; i++) {
        const obj = rowToObject_(headers, values[i]);
        if (obj['ステータス'] !== '確定') continue;
        const dateStr = formatDateOnly_(obj['予約日時']);
        if (!dateStr) continue;
        const headcount = Number(obj['人数']) || 0;
        bookedHeadcount[dateStr] = (bookedHeadcount[dateStr] || 0) + headcount;
        if (isLoungeCharter_(obj['スペース'])) {
          const start = getStartMinutes_(obj['予約日時']);
          if (start !== null) (charterStarts[dateStr] = charterStarts[dateStr] || []).push(start);
        }
      }
    } catch (err) {
      console.error('SheetService.getAvailability: 予約データの取得に失敗しました', err);
    }

    const lastDay = new Date(today);
    lastDay.setDate(today.getDate() + daysAhead);
    const holidays = getHolidayMap_(today, lastDay);
    const daySettings = getDaySettings();

    const result = [];
    for (let i = 0; i < daysAhead; i++) {
      const day = new Date(today);
      day.setDate(today.getDate() + i);
      const dateStr = Utilities.formatDate(day, 'Asia/Tokyo', 'yyyy-MM-dd');
      const status = getDayStatus_(dateStr, holidays, daySettings);
      const total = bookedHeadcount[dateStr] || 0;
      const entry = {
        date: dateStr,
        available: !status.closed && total < DAILY_CAPACITY,
        closed: status.closed,
        closedReason: status.closedReason,
        // 確定済みのラウンジ貸切の時間帯（予約フォームが、重なる時間のラウンジを選べなくするのに使う）
        charters: (charterStarts[dateStr] || []).map((m) => ({ start: m, end: m + CHARTER_HOURS * 60 }))
      };
      // 時間変更の日だけ、予約できる開始時刻を載せる（ない日はいつもの時間すべて）
      if (status.mode === 'custom' && !status.closed) entry.times = status.times;
      result.push(entry);
    }
    return result;
  }

  function getAllReservations() {
    try {
      const sheet = getSheet_();
      const values = sheet.getDataRange().getValues();
      const headers = values[0];
      const results = [];
      for (let i = 1; i < values.length; i++) {
        results.push(rowToObject_(headers, values[i]));
      }
      return results;
    } catch (err) {
      console.error('SheetService.getAllReservations failed', err);
      throw err;
    }
  }

  // 過去データ修正用: 電話番号列がスプレッドシートに数値として保存され先頭の0が消えている行を一括で文字列に戻す
  function fixPhoneNumberLeadingZeros() {
    try {
      const sheet = getSheet_();
      const values = sheet.getDataRange().getValues();
      const headers = values[0];
      const col = headers.indexOf('電話番号');
      if (col === -1) {
        console.error('SheetService.fixPhoneNumberLeadingZeros: 電話番号列が見つかりません');
        return 0;
      }
      let fixedCount = 0;
      for (let i = 1; i < values.length; i++) {
        const value = values[i][col];
        if (typeof value === 'number') {
          sheet.getRange(i + 1, col + 1).setValue(`'0${value}`);
          fixedCount++;
        }
      }
      console.log(`SheetService.fixPhoneNumberLeadingZeros: ${fixedCount}件の電話番号を修正しました`);
      return fixedCount;
    } catch (err) {
      console.error('SheetService.fixPhoneNumberLeadingZeros failed', err);
      throw err;
    }
  }

  const ARCHIVE_SHEET_NAME = '予約一覧_archive';
  const ARCHIVE_AFTER_DAYS = 180; // この日数より前の予約日時の確定済み/キャンセル済みデータをアーカイブへ退避する

  // メインシートの行数が増え続けて処理が遅くなるのを防ぐため、十分古い確定済み/キャンセル済みの
  // データを別シート（予約一覧_archive）へ移す。仮予約（対応待ち）は対象外。
  // 戻り値はアーカイブした件数
  function archiveOldReservations() {
    try {
      const spreadsheetId = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
      const ss = SpreadsheetApp.openById(spreadsheetId);
      const sheet = getSheet_();
      let archiveSheet = ss.getSheetByName(ARCHIVE_SHEET_NAME);
      if (!archiveSheet) {
        archiveSheet = ss.insertSheet(ARCHIVE_SHEET_NAME);
        archiveSheet.appendRow(HEADERS);
      }

      const values = sheet.getDataRange().getValues();
      const headers = values[0];
      const cutoff = new Date();
      cutoff.setDate(cutoff.getDate() - ARCHIVE_AFTER_DAYS);

      const rowIndexesToDelete = []; // 1-indexed、シート上の行番号
      for (let i = 1; i < values.length; i++) {
        const obj = rowToObject_(headers, values[i]);
        const status = obj['ステータス'];
        if (status !== '確定' && status !== 'キャンセル') continue; // 仮予約（対応待ち）は残す

        const raw = obj['予約日時'];
        const dt = raw instanceof Date ? raw : new Date(raw);
        if (isNaN(dt.getTime()) || dt >= cutoff) continue;

        archiveSheet.appendRow(values[i]);
        rowIndexesToDelete.push(i + 1);
      }

      // 行番号がずれないよう、後ろの行から順に削除する
      rowIndexesToDelete
        .sort((a, b) => b - a)
        .forEach((rowIndex) => sheet.deleteRow(rowIndex));

      console.log(`SheetService.archiveOldReservations: ${rowIndexesToDelete.length}件をアーカイブしました`);
      return rowIndexesToDelete.length;
    } catch (err) {
      console.error('SheetService.archiveOldReservations failed', err);
      throw err;
    }
  }

  // ---- LINE送信履歴 ----
  // システムが自動で送ったLINEメッセージは、LINE公式アカウントのチャット欄に表示されないため、
  // 送った文面と結果をこのシートに残し、管理画面の予約の詳細で確認できるようにする
  const LINE_LOG_SHEET_NAME = 'LINE送信履歴';
  const LINE_LOG_HEADERS = ['送信日時', '予約ID', '種類', '結果', '本文', 'エラー'];

  function getLineLogSheet_() {
    const spreadsheetId = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
    const ss = SpreadsheetApp.openById(spreadsheetId);
    let sheet = ss.getSheetByName(LINE_LOG_SHEET_NAME);
    if (!sheet) {
      sheet = ss.insertSheet(LINE_LOG_SHEET_NAME);
      sheet.appendRow(LINE_LOG_HEADERS);
    }
    return sheet;
  }

  function addLineLog(entry) {
    const sheet = getLineLogSheet_();
    sheet.appendRow([
      new Date(),
      sanitizeCell_(String(entry.reservationId || '')),
      sanitizeCell_(String(entry.kind || '')),
      entry.success ? '成功' : '失敗',
      sanitizeCell_(String(entry.text || '')),
      sanitizeCell_(String(entry.error || '').slice(0, 500))
    ]);
  }

  // 指定した予約のLINE送信履歴を古い順に返す（google.script.runで返せるよう日時はISO文字列にする）
  function getLineLogs(reservationId) {
    const sheet = getLineLogSheet_();
    const values = sheet.getDataRange().getValues();
    const results = [];
    for (let i = 1; i < values.length; i++) {
      if (String(values[i][1]) !== String(reservationId)) continue;
      const sentAt = values[i][0] instanceof Date ? values[i][0].toISOString() : String(values[i][0] || '');
      results.push({ sentAt: sentAt, kind: String(values[i][2] || ''), success: values[i][3] === '成功', text: String(values[i][4] || ''), error: String(values[i][5] || '') });
    }
    return results;
  }

  // ---- 日ごとの受付設定（管理画面のカレンダーで設定する「通常営業／休み／時間変更」） ----
  // 1日1行。登録がない日は、いつもの定休日（getClosedReason_()）どおりに扱う。
  // 「予約できる時間」は時間変更のときだけ使い、'15:00,15:30' のようにカンマ区切りで保存する
  const DAY_SETTINGS_SHEET_NAME = '受付設定';
  const DAY_SETTINGS_HEADERS = ['日付', '受付', '予約できる時間', '理由', '更新者', '更新日時'];
  const DAY_MODE_LABELS = { open: '通常営業', closed: '休み', custom: '時間変更' };

  function getDaySettingsSheet_() {
    const spreadsheetId = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
    const ss = SpreadsheetApp.openById(spreadsheetId);
    let sheet = ss.getSheetByName(DAY_SETTINGS_SHEET_NAME);
    if (!sheet) {
      sheet = ss.insertSheet(DAY_SETTINGS_SHEET_NAME);
      sheet.appendRow(DAY_SETTINGS_HEADERS);
    }
    return sheet;
  }

  // 日付・時刻はスプレッドシートに日付や時刻として解釈されないよう、先頭に「'」を付けて文字列で保存する
  function asText_(value) {
    return `'${value}`;
  }

  function cellToDateStr_(value) {
    if (value instanceof Date) return Utilities.formatDate(value, 'Asia/Tokyo', 'yyyy-MM-dd');
    return String(value || '').trim();
  }

  // { 'yyyy-MM-dd': { mode: 'open' | 'closed' | 'custom', times: ['15:00', ...], reason } } を返す
  function getDaySettings() {
    const settings = {};
    try {
      const values = getDaySettingsSheet_().getDataRange().getValues();
      for (let i = 1; i < values.length; i++) {
        const dateStr = cellToDateStr_(values[i][0]);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) continue;
        const mode = Object.keys(DAY_MODE_LABELS).find((key) => DAY_MODE_LABELS[key] === values[i][1]);
        if (!mode) continue;
        settings[dateStr] = {
          mode: mode,
          times: mode === 'custom' ? String(values[i][2] || '').split(',').map((t) => t.trim()).filter(Boolean) : [],
          reason: String(values[i][3] || '')
        };
      }
    } catch (err) {
      console.error('SheetService.getDaySettings failed', err);
    }
    return settings;
  }

  // settingがnullなら、その日の登録を消す（いつもの定休日どおりに戻す）
  function saveDaySetting(dateStr, setting, updatedBy) {
    try {
      const sheet = getDaySettingsSheet_();
      const values = sheet.getDataRange().getValues();
      let rowIndex = -1;
      for (let i = 1; i < values.length; i++) {
        if (cellToDateStr_(values[i][0]) === dateStr) { rowIndex = i + 1; break; }
      }
      if (!setting) {
        if (rowIndex !== -1) sheet.deleteRow(rowIndex);
        return;
      }
      const row = [
        asText_(dateStr),
        DAY_MODE_LABELS[setting.mode],
        setting.mode === 'custom' ? asText_(setting.times.join(',')) : '',
        sanitizeCell_(setting.reason || ''),
        sanitizeCell_(updatedBy || ''),
        new Date()
      ];
      if (rowIndex === -1) {
        sheet.appendRow(row);
      } else {
        sheet.getRange(rowIndex, 1, 1, row.length).setValues([row]);
      }
    } catch (err) {
      console.error('SheetService.saveDaySetting failed', err);
      throw err;
    }
  }

  return {
    getDaySettings: getDaySettings,
    saveDaySetting: saveDaySetting,
    addProvisionalReservation: addProvisionalReservation,
    addLineLog: addLineLog,
    getLineLogs: getLineLogs,
    getReservationById: getReservationById,
    updateReservation: updateReservation,
    getConfirmedReservationsForDate: getConfirmedReservationsForDate,
    getAvailability: getAvailability,
    DAILY_CAPACITY: DAILY_CAPACITY,
    getAllReservations: getAllReservations,
    fixPhoneNumberLeadingZeros: fixPhoneNumberLeadingZeros,
    archiveOldReservations: archiveOldReservations
  };
})();

// GASエディタで一度だけ手動実行して、既存データの電話番号の先頭0が消えている問題を一括修正する
function fixPhoneNumberLeadingZeros() {
  assertEditorRun_('fixPhoneNumberLeadingZeros');
  SheetService.fixPhoneNumberLeadingZeros();
}
