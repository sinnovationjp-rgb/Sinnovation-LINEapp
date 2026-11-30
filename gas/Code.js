function doGet(e) {
  if (e.parameter && e.parameter.page === 'approval' && e.parameter.id) {
    return renderApprovalPage_(e.parameter.id);
  }
  if (e.parameter && e.parameter.page === 'admin') {
    return renderAdminPage_(e.parameter.session);
  }
  const availability = SheetService.getAvailability(getBookingDaysAhead_());
  return jsonResponse_(availability);
}

// 予約フォームで予約できる期間（今日から何か月先の同じ日まで）。空き状況JSONの範囲とdoPostの受付範囲に使う
const BOOKING_MONTHS_AHEAD = 3;

// 予約できる最終日（今日からBOOKING_MONTHS_AHEADか月後の同じ日。その月に同じ日がなければ月末）の 'yyyy-MM-dd'
function getLastBookableDateStr_() {
  const today = new Date();
  const day = today.getDate();
  const last = new Date(today.getFullYear(), today.getMonth() + BOOKING_MONTHS_AHEAD, 1);
  const daysInMonth = new Date(last.getFullYear(), last.getMonth() + 1, 0).getDate();
  last.setDate(Math.min(day, daysInMonth));
  return Utilities.formatDate(last, 'Asia/Tokyo', 'yyyy-MM-dd');
}

// 今日から予約できる最終日までの日数（両端を含む）
function getBookingDaysAhead_() {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const last = new Date(getLastBookableDateStr_() + 'T00:00:00+09:00');
  return Math.round((last.getTime() - today.getTime()) / (24 * 60 * 60 * 1000)) + 1;
}

// スマホでは全角の「＠」「．」や英数字が入力されることがあるため、半角に揃えて前後の空白を除く
function normalizeEmail_(value) {
  return String(value || '')
    .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
    .replace(/\u3000/g, ' ')
    .trim();
}

// 「@」の前は、docomo・auの古いアドレスにある「..」や「@」直前の「.」も実在するため緩めに許可し、
// ドメインは「英数字とハイフンのラベル」を「.」でつないだ、英字2文字以上のTLDで終わる形に限る。
// frontend/js/reserve-form.js にも同じ正規表現がある（変えるときは両方そろえる）
const EMAIL_PATTERN = /^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+@(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}$/;

function isValidEmail_(email) {
  return EMAIL_PATTERN.test(String(email || ''));
}

// 1件の予約で受け付ける人数の上限（1日の合計人数の目安 SheetService.DAILY_CAPACITY とは別）。
// frontend/js/calendar.js の人数ボタンもこの人数まで表示する
const MAX_HEADCOUNT = 40;

function isValidHeadcount_(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= MAX_HEADCOUNT;
}

// ---- ラウンジ貸切 ----
// 貸切はスペース列に「ラウンジ・スペース（貸切）」として記録する（承認画面・管理画面・通知・カレンダーにそのまま表示される）。
// 料金は開始時刻で決める（18:00より前の開始は22,000円、18:00以降の開始は33,000円。いずれも3時間）。
// frontend/js/reserve-form.js にも同じ定数がある（変えるときは両方そろえる）
const LOUNGE_SPACE = 'ラウンジ・スペース';
const LOUNGE_CHARTER_SPACE = 'ラウンジ・スペース（貸切）';
const CHARTER_HOURS = 3;
const CHARTER_EVENING_START_MINUTES = 18 * 60;
const CHARTER_PRICE_DAYTIME = 22000;
const CHARTER_PRICE_EVENING = 33000;
// 確定済みの貸切と重なるかを判定するときの、通常利用（ラウンジ）の滞在時間の目安（2時間飲み放題に合わせる）
const LOUNGE_NORMAL_STAY_HOURS = 2;

function isLoungeCharter_(space) {
  return String(space || '').trim() === LOUNGE_CHARTER_SPACE;
}

function isLoungeSpace_(space) {
  const value = String(space || '').trim();
  return value === LOUNGE_SPACE || value === LOUNGE_CHARTER_SPACE;
}

// 予約日時（Dateオブジェクト、または 'yyyy-MM-ddTHH:mm(:ss)' 形式の文字列）の時刻を0時からの分数で返す。取れなければnull
function getStartMinutes_(datetime) {
  if (!datetime) return null;
  if (datetime instanceof Date) {
    if (isNaN(datetime.getTime())) return null;
    const hm = Utilities.formatDate(datetime, 'Asia/Tokyo', 'HH:mm').split(':').map(Number);
    return hm[0] * 60 + hm[1];
  }
  const m = String(datetime).match(/T(\d{2}):(\d{2})/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

// 貸切料金の表示用文字列（例: '33,000円／3時間（18時以降の開始）'）。貸切でなければ空文字
function getCharterPriceLabel_(space, datetime) {
  if (!isLoungeCharter_(space)) return '';
  const start = getStartMinutes_(datetime);
  if (start === null) return '';
  const evening = start >= CHARTER_EVENING_START_MINUTES;
  const price = evening ? CHARTER_PRICE_EVENING : CHARTER_PRICE_DAYTIME;
  return `${String(price).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}円／${CHARTER_HOURS}時間（${evening ? '18時以降' : '18時より前'}の開始）`;
}

// 通知文に差し込む「貸切料金」の行（貸切でなければ空配列）
function buildCharterPriceLines_(space, datetime) {
  const label = getCharterPriceLabel_(space, datetime);
  return label ? [`貸切料金: ${label}`] : [];
}

// ラウンジの新しい予約（開始startMinutes）が、確定済みの貸切（開始時刻の分数の配列）と重なるか。
// 貸切は開始から3時間、通常利用は2時間いるものとして判定する
function overlapsLoungeCharter_(space, startMinutes, charterStarts) {
  if (!isLoungeSpace_(space) || startMinutes === null) return false;
  const stay = (isLoungeCharter_(space) ? CHARTER_HOURS : LOUNGE_NORMAL_STAY_HOURS) * 60;
  return charterStarts.some((s) => startMinutes < s + CHARTER_HOURS * 60 && s < startMinutes + stay);
}

// 定休日（日曜・祝日）の判定。祝日一覧の取得に失敗した場合は、予約受付を止めないよう日曜のみで判定する
function getHolidayMap_(startDate, endDate) {
  try {
    return CalendarService.getJapaneseHolidays(startDate, endDate);
  } catch (err) {
    console.error('getHolidayMap_: 祝日の取得に失敗したため、日曜のみを定休日として扱います', err);
    return {};
  }
}

// 'yyyy-MM-dd' が定休日なら理由（'日曜定休' / 祝日名 / '年末年始休業'）を、営業日なら空文字を返す
function getClosedReason_(dateStr, holidays) {
  const parts = String(dateStr).split('-').map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return '';
  const mmdd = String(dateStr).slice(5); // 'MM-DD' を取り出す
  if (mmdd === '12-30' || mmdd === '12-31' || mmdd === '01-01' || mmdd === '01-02' || mmdd === '01-03') {
    return '年末年始休業';
  }
  if (new Date(Date.UTC(parts[0], parts[1] - 1, parts[2])).getUTCDay() === 0) return '日曜定休';
  return holidays && holidays[dateStr] ? `祝日（${holidays[dateStr]}）` : '';
}

// 予約フォームで選べる開始時刻（15:00〜21:00の30分刻み）。frontend/js/calendar.js にも同じ範囲がある（変えるときは両方そろえる）
const RESERVATION_TIMES = (function () {
  const times = [];
  for (let m = 15 * 60; m <= 21 * 60; m += 30) {
    times.push(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
  }
  return times;
})();

// その日の受付状況。管理画面で設定した「受付設定」シートの内容を、いつもの定休日（getClosedReason_）より優先する。
// 戻り値: { mode: 'open' | 'closed' | 'custom', closed, closedReason（お客様に見せる理由）, times（予約できる開始時刻）, baseClosedReason }
function getDayStatus_(dateStr, holidays, daySettings) {
  const baseClosedReason = getClosedReason_(dateStr, holidays);
  const setting = daySettings && daySettings[dateStr];
  const mode = setting ? setting.mode : (baseClosedReason ? 'closed' : 'open');
  const times = mode === 'custom'
    ? RESERVATION_TIMES.filter((t) => setting.times.indexOf(t) !== -1)
    : (mode === 'open' ? RESERVATION_TIMES.slice() : []);
  // 時間変更で予約できる時間を1つも選んでいない日は、休みと同じ扱いにする
  const closed = times.length === 0;
  return {
    mode: mode,
    closed: closed,
    closedReason: closed ? (setting ? '休み' : baseClosedReason) : '',
    times: times,
    baseClosedReason: baseClosedReason
  };
}

// 予約データの読み取り→判定→書き込みが複数リクエストで同時に走ると、スプレッドシートの
// 二重書き込みや、確定/キャンセル二重実行防止チェックがすり抜ける恐れがあるため、
// 予約を変更する処理はスクリプト全体で排他制御する
function withReservationLock_(fn) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000); // 最大10秒待つ
  } catch (err) {
    throw new Error('只今他の予約処理が混み合っています。少し時間をおいて再度お試しください。');
  }
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

function doPost(e) {
  let data;
  try {
    data = JSON.parse(e.postData.contents);
  } catch (err) {
    console.error('doPost: リクエストのパースに失敗しました', err);
    return jsonResponse_({ success: false, error: 'invalid request' });
  }

  if (!data.datetime || !data.name || !data.phone) {
    console.error('doPost: 必須項目が不足しています', data);
    return jsonResponse_({ success: false, error: '日時・氏名・電話番号は必須です' });
  }
  if (data.headcount !== undefined && data.headcount !== '' && !isValidHeadcount_(data.headcount)) {
    return jsonResponse_({ success: false, error: `人数は1〜${MAX_HEADCOUNT}名でお選びください` });
  }
  const reserveDateStr = String(data.datetime).slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(reserveDateStr) && reserveDateStr > getLastBookableDateStr_()) {
    return jsonResponse_({ success: false, error: `ご予約は${BOOKING_MONTHS_AHEAD}か月先までの日付でお選びください` });
  }
  const reserveDay = new Date(reserveDateStr + 'T00:00:00+09:00');
  if (!isNaN(reserveDay.getTime())) {
    const nextDay = new Date(reserveDay.getTime() + 24 * 60 * 60 * 1000);
    const dayStatus = getDayStatus_(reserveDateStr, getHolidayMap_(reserveDay, nextDay), SheetService.getDaySettings());
    if (dayStatus.closed) {
      return jsonResponse_({ success: false, error: 'この日はお休みのため、ご予約いただけません。別の日をお選びください' });
    }
    if (dayStatus.times.indexOf(String(data.datetime).slice(11, 16)) === -1) {
      return jsonResponse_({ success: false, error: 'この時間はご予約を受け付けていません。別の時間をお選びください' });
    }
  }
  data.email = normalizeEmail_(data.email);
  if (data.email && !isValidEmail_(data.email)) {
    return jsonResponse_({ success: false, error: 'メールアドレスの形式が正しくありません' });
  }

  try {
    const id = withReservationLock_(() => {
      // 確定済みのラウンジ貸切と時間が重なるラウンジの予約は受け付けない（フォームでも選べないようにしているが、念のためサーバーでも確認する）
      if (isLoungeSpace_(data.space) && /^\d{4}-\d{2}-\d{2}$/.test(reserveDateStr)) {
        const charterStarts = SheetService.getConfirmedReservationsForDate(reserveDateStr)
          .filter((r) => isLoungeCharter_(r['スペース']))
          .map((r) => getStartMinutes_(r['予約日時']))
          .filter((m) => m !== null);
        if (overlapsLoungeCharter_(data.space, getStartMinutes_(data.datetime), charterStarts)) {
          return null;
        }
      }
      return SheetService.addProvisionalReservation(data);
    });
    if (!id) {
      return jsonResponse_({ success: false, error: 'この時間帯はラウンジの貸切のご予約が入っているため、ラウンジはお選びいただけません。時間かスペースを変えてお試しください' });
    }
    const approvalUrl = getWebAppUrl_() + '?page=approval&id=' + id;
    NotifyService.send(buildProvisionalMessage_(id, data, approvalUrl));
    sendEmail_(data.email, '【oO SPACE】ご予約を受け付けました', buildProvisionalEmailBody_(data));
    if (data.userId) {
      const lineOk = LineService.pushProvisional(data.userId, data, id);
      if (!lineOk) {
        NotifyService.send(`⚠️ LINE仮予約受付通知の送信に失敗しました（予約ID ${id}）`);
      }
    } else {
      console.warn(`doPost: LINE UserIdが空のため仮予約受付通知を送信できません（予約ID ${id}）`);
    }
    return jsonResponse_({ success: true, id: id });
  } catch (err) {
    console.error('doPost: 仮予約処理に失敗しました', err);
    return jsonResponse_({ success: false, error: String(err) });
  }
}

function approveReservation(id, editedData) {
  try {
    if (!id) {
      throw new Error('予約IDが指定されていません（承認画面の読み込みに失敗している可能性があります。リンクを開き直してください）');
    }

    const lockResult = withReservationLock_(() => {
      const reservation = SheetService.getReservationById(id);
      if (!reservation) {
        throw new Error(`予約ID ${id} が見つかりません`);
      }
      if (reservation['ステータス'] === '確定') {
        // 承認リンクの二重送信・連打・画面の再読み込みなどで同じ予約が再度承認された場合、
        // カレンダーの二重登録やLINE/メール/Discordの二重通知を防ぐため、何もせず成功を返す
        console.warn(`approveReservation: 予約ID ${id} は既に確定済みのため、処理をスキップします`);
        return { alreadyProcessed: true };
      }
      if (reservation['ステータス'] === 'キャンセル') {
        // 古い承認リンクから押された場合などに、キャンセル（却下）済みの予約が確定に戻り、
        // カレンダー登録やお客様への確定通知が行われてしまうのを防ぐ
        throw new Error('この予約はキャンセル（却下）済みのため承認できません。改めて受け付ける場合は、管理画面の「予約を追加」から登録してください');
      }

      // editedDataは承認画面のフォームから届く値。LINE UserIdなどフォームにない項目まで
      // 上書きされないよう、フォームが実際に持つ項目だけを許可リストとして反映する
      const EDITABLE_FIELDS = ['予約日時', '人数', 'スペース', '飲み放題', 'ご利用履歴', '氏名（カタカナ）', '電話番号', 'メールアドレス', '備考', 'スタッフメモ'];
      const safeEdits = {};
      EDITABLE_FIELDS.forEach((key) => {
        if (editedData && Object.prototype.hasOwnProperty.call(editedData, key)) {
          safeEdits[key] = editedData[key];
        }
      });
      if (Object.prototype.hasOwnProperty.call(safeEdits, 'メールアドレス')) {
        safeEdits['メールアドレス'] = normalizeEmail_(safeEdits['メールアドレス']);
        if (safeEdits['メールアドレス'] && !isValidEmail_(safeEdits['メールアドレス'])) {
          throw new Error('メールアドレスの形式が正しくありません');
        }
      }
      const confirmed = Object.assign({}, reservation, safeEdits);

      SheetService.updateReservation(id, {
        'ステータス': '確定',
        '予約日時': confirmed['予約日時'],
        '人数': confirmed['人数'],
        'スペース': confirmed['スペース'],
        '飲み放題': confirmed['飲み放題'],
        'ご利用履歴': confirmed['ご利用履歴'],
        '氏名（カタカナ）': confirmed['氏名（カタカナ）'],
        '電話番号': confirmed['電話番号'],
        'メールアドレス': confirmed['メールアドレス'],
        '備考': confirmed['備考'],
        'スタッフメモ': confirmed['スタッフメモ']
      });

      try {
        const event = CalendarService.createEvent({
          datetime: confirmed['予約日時'],
          headcount: confirmed['人数'],
          space: confirmed['スペース'],
          drink: confirmed['飲み放題'],
          name: confirmed['氏名（カタカナ）'],
          description: buildEventDescription_(confirmed)
        });
        SheetService.updateReservation(id, { 'カレンダーイベントID': event.getId() });
      } catch (calendarErr) {
        console.error(`approveReservation: カレンダー登録に失敗しました（予約ID ${id}）。スプレッドシートの確定・通知は続行します`, calendarErr);
        NotifyService.send(`⚠️ カレンダー登録に失敗しました（予約ID ${id}）。手動でカレンダーに追加してください。\nエラー: ${calendarErr}`);
      }

      return { confirmed: confirmed };
    });

    if (lockResult.alreadyProcessed) {
      return { success: true };
    }
    const confirmed = lockResult.confirmed;

    NotifyService.send(buildConfirmedMessage_(confirmed));

    const userId = confirmed['LINE UserId'];
    if (userId) {
      const lineOk = LineService.pushConfirmation(userId, confirmed);
      if (!lineOk) {
        NotifyService.send(`⚠️ LINE確定通知の送信に失敗しました（予約ID ${id}）。お客様に電話等で確認をお願いします。`);
      }
    } else {
      console.warn(`approveReservation: LINE UserIdが空のため確定通知を送信できません（予約ID ${id}）`);
    }

    sendEmail_(confirmed['メールアドレス'], '【oO SPACE】ご予約が確定しました', buildConfirmedEmailBody_(confirmed));

    return { success: true };
  } catch (err) {
    console.error('approveReservation failed', err);
    return { success: false, error: String(err) };
  }
}

function renderApprovalPage_(id) {
  const reservation = SheetService.getReservationById(id);
  const template = HtmlService.createTemplateFromFile('ApprovalPage');
  template.reservationId = id;
  template.reservation = reservation;
  return template.evaluate().setTitle('予約承認');
}

// 管理者アカウントのみアクセス許可（スクリプトプロパティADMIN_EMAILSに登録されたメールアドレスの一覧と照合）
// 承認・却下・キャンセル・ユーザー管理など「操作」を伴う機能はすべてこれで判定する
function isAuthorizedAdmin_(sessionToken) {
  return getUserRole_(sessionToken) === 'admin';
}

// 画面を閲覧できるか（管理者 or 閲覧者）。操作の可否は別途isAuthorizedAdmin_()で判定する
function isAuthorizedViewer_(sessionToken) {
  return getUserRole_(sessionToken) !== null;
}

// 現在の利用者の権限（'admin' | 'viewer' | null）を返す。
// 「自分として実行」のWebアプリでは、Session.getActiveUser()はスクリプト所有者と同じWorkspaceドメイン
// （sinnovation.jp）のユーザーにしかメールアドレスを返さない（Googleの仕様）。そのためGmail等の社外アカウントは、
// メールで受け取ったログインリンクのセッショントークンで本人確認する
function getUserRole_(sessionToken) {
  const googleRole = getRoleForEmail_(Session.getActiveUser().getEmail());
  if (googleRole) return googleRole;
  return getRoleForEmail_(getSessionEmail_(sessionToken));
}

function getRoleForEmail_(email) {
  const lower = String(email || '').trim().toLowerCase();
  if (!lower) return null;
  if (getAdminEmailList_().some((e) => e.toLowerCase() === lower)) return 'admin';
  if (getViewerEmailList_().some((e) => e.toLowerCase() === lower)) return 'viewer';
  return null;
}

// 末尾が「_」でないトップレベル関数は、承認画面・管理者画面などHtmlServiceのページを開いた人なら誰でも（匿名でも）
// ブラウザの開発者ツールから google.script.run.<関数名>() で呼び出せ、スクリプト所有者の権限で実行されてしまう。
// GASエディタやトリガーからだけ実行したい保守・診断用の関数は、先頭で以下のガードを呼んでWebアプリ経由の呼び出しを拒否する
// （末尾を「_」にするとgoogle.script.runからは隠れるが、エディタの関数選択プルダウンからも消えてしまうため使えない）

// Webアプリは「自分として実行（USER_DEPLOYING）」でデプロイしているため、Webアプリ経由の呼び出しでは
// getEffectiveUser()が常にスクリプト所有者になる一方、getActiveUser()は訪問者（匿名・社外アカウントなら空文字）になる。
// GASエディタからの実行では両者とも実行した本人になって一致するので、これで呼び出し元を区別できる
function isEditorRun_() {
  const active = (Session.getActiveUser().getEmail() || '').toLowerCase();
  const effective = (Session.getEffectiveUser().getEmail() || '').toLowerCase();
  return !!active && active === effective;
}

// トリガー実行時にgetActiveUser()でメールアドレスが取れるかはGASのドキュメント上保証されていないため、
// トリガーが渡すイベントオブジェクトのtriggerUidを、このプロジェクトに登録済みのトリガーのIDと照合して判定する
function isOwnTriggerRun_(e, handlerFunction) {
  const triggerUid = e && e.triggerUid ? String(e.triggerUid) : '';
  if (!triggerUid) return false;
  return ScriptApp.getProjectTriggers().some(
    (trigger) => trigger.getUniqueId() === triggerUid && trigger.getHandlerFunction() === handlerFunction
  );
}

function assertEditorRun_(functionName) {
  if (!isEditorRun_()) {
    throw new Error(`${functionName}はGASエディタからのみ実行できます`);
  }
}

// トリガーのハンドラー関数用（エディタからの手動実行も許可する）
function assertEditorOrTriggerRun_(e, functionName) {
  if (!isEditorRun_() && !isOwnTriggerRun_(e, functionName)) {
    throw new Error(`${functionName}はGASエディタまたはトリガーからのみ実行できます`);
  }
}

const LOGIN_SESSION_PREFIX = 'LOGIN_SESSION_';
const LOGIN_SESSION_DAYS = 7;
// スクリプトプロパティ LONG_LOGIN_EMAILS（カンマ区切り）に載っているアドレスは、ログインリンクの有効期限を
// 実質無期限（100年）にする。一度リンクを開いてブックマークすれば、以降はログイン操作なしで入れる。
// 権限は毎回ADMIN_EMAILS/VIEWER_EMAILSと照合し直すので、ユーザー管理から削除すれば即座に入れなくなる（ログアウトでも無効化）
const LONG_LOGIN_SESSION_DAYS = 36500;

function isLongLoginEmail_(email) {
  const lower = String(email || '').trim().toLowerCase();
  if (!lower) return false;
  return (PropertiesService.getScriptProperties().getProperty('LONG_LOGIN_EMAILS') || '')
    .split(',')
    .some((e) => e.trim().toLowerCase() === lower);
}

// セッショントークンに紐づくメールアドレスを返す（無効・期限切れならnull）
function getSessionEmail_(sessionToken) {
  if (!isValidSessionTokenFormat_(sessionToken)) return null;
  const props = PropertiesService.getScriptProperties();
  const raw = props.getProperty(LOGIN_SESSION_PREFIX + sessionToken);
  if (!raw) return null;
  try {
    const session = JSON.parse(raw);
    if (!session.expiresAt || session.expiresAt < Date.now()) {
      props.deleteProperty(LOGIN_SESSION_PREFIX + sessionToken);
      return null;
    }
    return session.email || null;
  } catch (err) {
    console.error('getSessionEmail_: セッション情報の読み取りに失敗しました', err);
    return null;
  }
}

function isValidSessionTokenFormat_(token) {
  return typeof token === 'string' && /^[a-f0-9]{64}$/.test(token);
}

function deleteExpiredSessions_(props) {
  const now = Date.now();
  props.getKeys().forEach((key) => {
    if (key.indexOf(LOGIN_SESSION_PREFIX) !== 0) return;
    try {
      const session = JSON.parse(props.getProperty(key));
      if (!session.expiresAt || session.expiresAt < now) props.deleteProperty(key);
    } catch (err) {
      props.deleteProperty(key);
    }
  });
}

// ログイン画面から呼ばれる。登録済みのメールアドレスであれば、ログイン用リンクをそのアドレスへ送る。
// 登録の有無が外部から判別できないよう、未登録でも同じ応答を返す
function requestAdminLoginLink(email) {
  const genericResponse = { success: true, message: '登録済みのメールアドレスであれば、ログイン用のリンクを送信しました。メールをご確認ください。' };
  try {
    const trimmed = normalizeEmail_(email);
    if (!isValidEmail_(trimmed)) {
      return { success: false, error: '正しいメールアドレスを入力してください' };
    }
    const lower = trimmed.toLowerCase();
    if (!getRoleForEmail_(lower)) {
      console.warn(`requestAdminLoginLink: 未登録のメールアドレスからのログイン要求（${lower}）`);
      return genericResponse;
    }

    // 連打やいたずらによるメール大量送信を防ぐため、同じアドレスへの送信は1分に1回まで
    const cache = CacheService.getScriptCache();
    const throttleKey = 'LOGIN_LINK_SENT_' + lower;
    if (cache.get(throttleKey)) {
      return genericResponse;
    }

    const props = PropertiesService.getScriptProperties();
    deleteExpiredSessions_(props);
    const token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').toLowerCase();
    const isLongLogin = isLongLoginEmail_(lower);
    const expiresAt = Date.now() + (isLongLogin ? LONG_LOGIN_SESSION_DAYS : LOGIN_SESSION_DAYS) * 24 * 60 * 60 * 1000;
    props.setProperty(LOGIN_SESSION_PREFIX + token, JSON.stringify({ email: lower, expiresAt: expiresAt }));

    const loginUrl = getWebAppUrl_() + '?page=admin&session=' + token;
    checkEmailQuota_();
    MailApp.sendEmail({
      to: trimmed,
      subject: '【oO SPACE】予約管理画面へのログインリンク',
      body: [
        '予約管理画面へのログインリンクです。下記のURLを開いてください。',
        '',
        loginUrl,
        '',
        isLongLogin
          ? 'このリンクは有効期限がありません。ブックマークしておくと、次回からはログインなしで開けます。他の人には絶対に共有しないでください（ログアウトすると無効になります）。'
          : `このリンクは${LOGIN_SESSION_DAYS}日間有効です。他の人には共有しないでください。`,
        'このメールに心当たりがない場合は、破棄してください。'
      ].join('\n'),
      name: 'oO SPACE'
    });
    cache.put(throttleKey, '1', 60);
    return genericResponse;
  } catch (err) {
    console.error('requestAdminLoginLink failed', err);
    return { success: false, error: 'ログインリンクの送信に失敗しました。時間をおいて再度お試しください。' };
  }
}

// メールやDiscordに載せるWebアプリのURL。ScriptApp.getService().getUrl()は、実際には開けないURLや
// Workspaceドメイン限定の /a/macros/<ドメイン>/ 形式のURLを返すことがあり、社外の人が開けない恐れがあるため、
// 実際に社外アカウントで開けることを確認したURLをスクリプトプロパティWEB_APP_URLに設定して使う
const WEB_APP_URL_PATTERN = /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/;

function getWebAppUrl_() {
  const configured = (PropertiesService.getScriptProperties().getProperty('WEB_APP_URL') || '').trim().split('?')[0];
  if (configured) return configured;
  return (ScriptApp.getService().getUrl() || '').replace(/\/a\/macros\/[^/]+\//, '/macros/');
}

function logoutAdminSession(sessionToken) {
  if (isValidSessionTokenFormat_(sessionToken)) {
    PropertiesService.getScriptProperties().deleteProperty(LOGIN_SESSION_PREFIX + sessionToken);
  }
  return { success: true };
}

function getAdminEmailList_() {
  return (PropertiesService.getScriptProperties().getProperty('ADMIN_EMAILS') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function getViewerEmailList_() {
  return (PropertiesService.getScriptProperties().getProperty('VIEWER_EMAILS') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function getAllUsersList_() {
  const admins = getAdminEmailList_().map((email) => ({ email: email, role: 'admin' }));
  const viewers = getViewerEmailList_().map((email) => ({ email: email, role: 'viewer' }));
  return admins.concat(viewers);
}

// 管理者画面から、現在登録されている管理者・閲覧者の一覧を取得する（管理者のみ）
function getAllUsers(sessionToken) {
  if (!isAuthorizedAdmin_(sessionToken)) {
    return { success: false, error: 'アクセス権がありません' };
  }
  return { success: true, users: getAllUsersList_() };
}

// 管理者画面から、新しいユーザー（管理者 or 閲覧者）を追加する（管理者のみ）
function addUser(email, role, sessionToken) {
  try {
    if (!isAuthorizedAdmin_(sessionToken)) {
      throw new Error('アクセス権がありません');
    }
    if (role !== 'admin' && role !== 'viewer') {
      throw new Error('権限の指定が正しくありません');
    }
    const trimmed = normalizeEmail_(email);
    if (!isValidEmail_(trimmed)) {
      throw new Error('正しいメールアドレスを入力してください');
    }
    const lower = trimmed.toLowerCase();
    const admins = getAdminEmailList_();
    const viewers = getViewerEmailList_();
    if (admins.some((e) => e.toLowerCase() === lower) || viewers.some((e) => e.toLowerCase() === lower)) {
      throw new Error('既に登録されています');
    }

    const props = PropertiesService.getScriptProperties();
    if (role === 'admin') {
      admins.push(trimmed);
      props.setProperty('ADMIN_EMAILS', admins.join(','));
    } else {
      viewers.push(trimmed);
      props.setProperty('VIEWER_EMAILS', viewers.join(','));
    }
    return { success: true, users: getAllUsersList_() };
  } catch (err) {
    console.error('addUser failed', err);
    return { success: false, error: String(err.message || err) };
  }
}

// 管理者画面から、ユーザーを削除する（管理者が0人になる操作は拒否する）（管理者のみ）
function removeUser(email, sessionToken) {
  try {
    if (!isAuthorizedAdmin_(sessionToken)) {
      throw new Error('アクセス権がありません');
    }
    const target = String(email || '').trim().toLowerCase();
    const admins = getAdminEmailList_();
    const viewers = getViewerEmailList_();
    const wasAdmin = admins.some((e) => e.toLowerCase() === target);
    const wasViewer = viewers.some((e) => e.toLowerCase() === target);
    if (!wasAdmin && !wasViewer) {
      throw new Error('指定されたメールアドレスは登録されていません');
    }
    if (wasAdmin && admins.length === 1) {
      throw new Error('管理者が0人になるため削除できません。先に別の管理者を追加してください');
    }

    const props = PropertiesService.getScriptProperties();
    if (wasAdmin) {
      props.setProperty('ADMIN_EMAILS', admins.filter((e) => e.toLowerCase() !== target).join(','));
    }
    if (wasViewer) {
      props.setProperty('VIEWER_EMAILS', viewers.filter((e) => e.toLowerCase() !== target).join(','));
    }
    return { success: true, users: getAllUsersList_() };
  } catch (err) {
    console.error('removeUser failed', err);
    return { success: false, error: String(err.message || err) };
  }
}

// 管理者画面から、既存ユーザーの権限（管理者⇔閲覧者）を切り替える（管理者のみ）
function setUserRole(email, role, sessionToken) {
  try {
    if (!isAuthorizedAdmin_(sessionToken)) {
      throw new Error('アクセス権がありません');
    }
    if (role !== 'admin' && role !== 'viewer') {
      throw new Error('権限の指定が正しくありません');
    }
    const target = String(email || '').trim().toLowerCase();
    const admins = getAdminEmailList_();
    const viewers = getViewerEmailList_();
    const adminEntry = admins.find((e) => e.toLowerCase() === target);
    const viewerEntry = viewers.find((e) => e.toLowerCase() === target);
    const original = adminEntry || viewerEntry;
    if (!original) {
      throw new Error('指定されたメールアドレスは登録されていません');
    }
    const currentRole = adminEntry ? 'admin' : 'viewer';
    if (currentRole === role) {
      return { success: true, users: getAllUsersList_() };
    }
    if (currentRole === 'admin' && admins.length === 1) {
      throw new Error('管理者が0人になるため変更できません。先に別の管理者を追加してください');
    }

    const newAdmins = admins.filter((e) => e.toLowerCase() !== target);
    const newViewers = viewers.filter((e) => e.toLowerCase() !== target);
    if (role === 'admin') {
      newAdmins.push(original);
    } else {
      newViewers.push(original);
    }
    const props = PropertiesService.getScriptProperties();
    props.setProperty('ADMIN_EMAILS', newAdmins.join(','));
    props.setProperty('VIEWER_EMAILS', newViewers.join(','));
    return { success: true, users: getAllUsersList_() };
  } catch (err) {
    console.error('setUserRole failed', err);
    return { success: false, error: String(err.message || err) };
  }
}

// 管理画面の予約の詳細に表示する、その予約でシステムが自動送信したLINEメッセージの履歴（管理者・閲覧者）
function getLineMessageLog(id, sessionToken) {
  try {
    if (!isAuthorizedViewer_(sessionToken)) {
      throw new Error('アクセス権がありません');
    }
    return { success: true, logs: SheetService.getLineLogs(String(id || '')) };
  } catch (err) {
    console.error('getLineMessageLog failed', err);
    return { success: false, error: String(err.message || err) };
  }
}

function renderAdminPage_(sessionToken) {
  const role = getUserRole_(sessionToken);
  if (!role) {
    const login = HtmlService.createTemplateFromFile('AdminLoginPage');
    login.sessionExpired = Boolean(sessionToken);
    return login.evaluate().setTitle('予約管理 ログイン');
  }
  // Googleアカウントで認証できた場合（sinnovation.jpのスタッフ）はトークン不要なので画面に渡さない
  const googleRole = getRoleForEmail_(Session.getActiveUser().getEmail());
  const template = HtmlService.createTemplateFromFile('AdminPage');
  template.reservations = SheetService.getAllReservations();
  template.role = role;
  template.sessionToken = googleRole ? null : sessionToken;
  // 人数の上限は画面に直書きせず、サーバーの定数を渡す（変えるときはCode.jsとSheetService.jsだけでよい）
  template.maxHeadcount = MAX_HEADCOUNT;
  template.dailyCapacity = SheetService.DAILY_CAPACITY;
  // カレンダー表示で祝日を定休日として表示するため、前後の期間の祝日を渡す（取得失敗時は空＝日曜のみ）
  const holidayStart = new Date();
  holidayStart.setMonth(holidayStart.getMonth() - 6, 1);
  const holidayEnd = new Date();
  holidayEnd.setMonth(holidayEnd.getMonth() + BOOKING_MONTHS_AHEAD + 2, 1);
  const holidays = getHolidayMap_(holidayStart, holidayEnd);
  // カレンダー表示の「いつもの定休日」（日曜・祝日・年末年始）。判定はgetClosedReason_()に一本化し、画面側で同じ処理を持たない
  template.baseClosed = buildBaseClosedMap_(holidayStart, holidayEnd, holidays);
  template.daySettings = SheetService.getDaySettings();
  template.reservationTimes = RESERVATION_TIMES;
  return template.evaluate().setTitle('予約管理');
}

// startDate〜endDateの、いつもの定休日 { 'yyyy-MM-dd': '日曜定休' など } を返す
function buildBaseClosedMap_(startDate, endDate, holidays) {
  const map = {};
  const day = new Date(startDate);
  while (day < endDate) {
    const dateStr = Utilities.formatDate(day, 'Asia/Tokyo', 'yyyy-MM-dd');
    const reason = getClosedReason_(dateStr, holidays);
    if (reason) map[dateStr] = reason;
    day.setDate(day.getDate() + 1);
  }
  return map;
}

// 操作した管理者のメールアドレス（受付設定シートの「更新者」に残す）
function getActorEmail_(sessionToken) {
  return Session.getActiveUser().getEmail() || getSessionEmail_(sessionToken) || '';
}

// 受付設定の理由（スタッフ用のメモ。お客様には表示しない）の最大文字数
const DAY_SETTING_REASON_MAX_LENGTH = 200;

// 管理画面のカレンダーから、その日の受付（通常営業／休み／時間変更）を保存する（管理者のみ）。
// setting: { mode: 'open' | 'closed' | 'custom', times: ['15:00', ...], reason }。
// すでに入っている予約は変更・キャンセルしない（スタッフが個別に対応する）
function saveDaySetting(dateStr, setting, sessionToken) {
  try {
    if (!isAuthorizedAdmin_(sessionToken)) {
      throw new Error('アクセス権がありません');
    }
    const date = String(dateStr || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new Error('日付が正しくありません');
    }
    const input = setting || {};
    if (['open', 'closed', 'custom'].indexOf(input.mode) === -1) {
      throw new Error('受付の指定が正しくありません');
    }
    const reason = String(input.reason == null ? '' : input.reason).trim();
    if (reason.length > DAY_SETTING_REASON_MAX_LENGTH) {
      throw new Error(`理由は${DAY_SETTING_REASON_MAX_LENGTH}文字以内で入力してください`);
    }
    const requested = Array.isArray(input.times) ? input.times.map(String) : [];
    const times = RESERVATION_TIMES.filter((t) => requested.indexOf(t) !== -1);

    const day = new Date(date + 'T00:00:00+09:00');
    const baseClosed = !!getClosedReason_(date, getHolidayMap_(day, new Date(day.getTime() + 24 * 60 * 60 * 1000)));
    // いつもと同じ状態（日曜を休み、平日を通常営業）に戻した場合は、登録を消す
    const isDefault = (input.mode === 'closed' && baseClosed) || (input.mode === 'open' && !baseClosed);

    withReservationLock_(() => {
      SheetService.saveDaySetting(date, isDefault ? null : { mode: input.mode, times: times, reason: reason }, getActorEmail_(sessionToken));
    });
    return { success: true, daySettings: SheetService.getDaySettings() };
  } catch (err) {
    console.error('saveDaySetting failed', err);
    return { success: false, error: String(err.message || err) };
  }
}

// 管理画面から予約の日時を変更する（管理者のみ、仮予約・確定のみ）。休みの日や時間外も選べる（スタッフの判断で変更するため）。
// 確定済みでカレンダーに予定があれば予定も移動し、Discordに通知する。notifyLineがtrueでLINE連携があれば、お客様にLINEで知らせる
function updateReservationDatetime(id, datetime, notifyLine, sessionToken) {
  try {
    if (!isAuthorizedAdmin_(sessionToken)) {
      throw new Error('アクセス権がありません');
    }
    if (!id) {
      throw new Error('予約IDが指定されていません');
    }
    const value = String(datetime || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) || isNaN(new Date(value + ':00+09:00').getTime())) {
      throw new Error('日付と時刻を正しく入力してください');
    }
    const newDatetime = value + ':00';

    const result = withReservationLock_(() => {
      const reservation = SheetService.getReservationById(id);
      if (!reservation) {
        throw new Error(`予約ID ${id} が見つかりません`);
      }
      if (reservation['ステータス'] === 'キャンセル') {
        throw new Error('キャンセル済みの予約は変更できません');
      }
      const oldDatetime = reservation['予約日時'];
      if (formatDateTimeForDisplay_(oldDatetime) === formatDateTimeForDisplay_(newDatetime)) {
        return { reservation: reservation, changed: false };
      }
      SheetService.updateReservation(id, { '予約日時': newDatetime });
      const updated = Object.assign({}, reservation, { '予約日時': newDatetime });

      if (reservation['ステータス'] === '確定' && reservation['カレンダーイベントID']) {
        try {
          CalendarService.updateEventTime(reservation['カレンダーイベントID'], newDatetime, updated['スペース']);
        } catch (calendarErr) {
          console.error(`updateReservationDatetime: カレンダーの予定の移動に失敗しました（予約ID ${id}）`, calendarErr);
          NotifyService.send(`⚠️ カレンダーの予定の日時変更に失敗しました（予約ID ${id}）。手動で修正してください。\nエラー: ${calendarErr}`);
        }
      }
      return { reservation: updated, changed: true, oldDatetime: oldDatetime };
    });

    if (result.changed) {
      const r = result.reservation;
      NotifyService.send([
        '予約の日時が変更されました（管理画面）',
        `日時: ${formatDateTimeForDisplay_(result.oldDatetime)} → ${formatDateTimeForDisplay_(r['予約日時'])}`,
        `人数: ${r['人数'] || ''}名`,
        `スペース: ${r['スペース'] || ''}`,
        `氏名: ${r['氏名（カタカナ）'] || ''}`,
        `ステータス: ${r['ステータス']}`
      ].join('\n'));

      if (notifyLine && r['LINE UserId']) {
        const lineOk = LineService.pushDatetimeChange(r['LINE UserId'], r, result.oldDatetime);
        if (!lineOk) {
          NotifyService.send(`⚠️ LINE日時変更通知の送信に失敗しました（予約ID ${id}）。お客様に電話等でお知らせください。`);
        }
      }
    }
    return { success: true, reservation: JSON.parse(JSON.stringify(result.reservation)) };
  } catch (err) {
    console.error('updateReservationDatetime failed', err);
    return { success: false, error: String(err.message || err) };
  }
}

// 管理画面から予約の人数を変更する（管理者のみ）。確定済みでカレンダーに予定がある場合は、予定のタイトルも更新する。
// お客様への自動連絡はしない（変更はお客様からの依頼で行う想定のため）
function updateReservationHeadcount(id, headcount, sessionToken) {
  try {
    if (!isAuthorizedAdmin_(sessionToken)) {
      throw new Error('アクセス権がありません');
    }
    if (!id) {
      throw new Error('予約IDが指定されていません');
    }
    if (!isValidHeadcount_(headcount)) {
      throw new Error(`人数は1〜${MAX_HEADCOUNT}名で入力してください`);
    }
    const newHeadcount = Number(headcount);

    const result = withReservationLock_(() => {
      const reservation = SheetService.getReservationById(id);
      if (!reservation) {
        throw new Error(`予約ID ${id} が見つかりません`);
      }
      if (reservation['ステータス'] === 'キャンセル') {
        throw new Error('キャンセル済みの予約は変更できません');
      }
      const oldHeadcount = reservation['人数'];
      if (Number(oldHeadcount) === newHeadcount) {
        return { reservation: reservation, changed: false };
      }
      SheetService.updateReservation(id, { '人数': newHeadcount });
      const updated = Object.assign({}, reservation, { '人数': newHeadcount });

      if (reservation['ステータス'] === '確定' && reservation['カレンダーイベントID']) {
        try {
          CalendarService.updateEventTitle(reservation['カレンダーイベントID'], {
            space: updated['スペース'],
            name: updated['氏名（カタカナ）'],
            headcount: newHeadcount,
            drink: updated['飲み放題']
          });
        } catch (calendarErr) {
          console.error(`updateReservationHeadcount: カレンダーの予定更新に失敗しました（予約ID ${id}）`, calendarErr);
          NotifyService.send(`⚠️ カレンダーの予定の人数更新に失敗しました（予約ID ${id}）。手動で修正してください。\nエラー: ${calendarErr}`);
        }
      }
      return { reservation: updated, changed: true, oldHeadcount: oldHeadcount };
    });

    if (result.changed) {
      const r = result.reservation;
      NotifyService.send([
        '予約の人数が変更されました（管理画面）',
        `日時: ${formatDateTimeForDisplay_(r['予約日時'])}`,
        `氏名: ${r['氏名（カタカナ）'] || ''}`,
        `人数: ${result.oldHeadcount}名 → ${newHeadcount}名`,
        `ステータス: ${r['ステータス']}`
      ].join('\n'));
    }
    return { success: true, reservation: JSON.parse(JSON.stringify(result.reservation)) };
  } catch (err) {
    console.error('updateReservationHeadcount failed', err);
    return { success: false, error: String(err.message || err) };
  }
}

// スタッフメモ（社内向けの説明。お客様には送らない）の最大文字数
const STAFF_MEMO_MAX_LENGTH = 2000;

// カレンダー予定の説明欄: お客様の備考とスタッフメモをまとめる（電話番号などは入れない）
function buildEventDescription_(reservation) {
  const lines = [];
  if (reservation['備考']) lines.push(`備考: ${reservation['備考']}`);
  if (reservation['スタッフメモ']) lines.push(`スタッフメモ: ${reservation['スタッフメモ']}`);
  return lines.join('\n');
}

// 管理画面からスタッフメモを編集する（管理者のみ）。確定済みでカレンダーに予定がある場合は説明欄も更新する。
// 社内向けのメモなので、お客様・Discordへの通知はしない
function updateReservationStaffMemo(id, memo, sessionToken) {
  try {
    if (!isAuthorizedAdmin_(sessionToken)) {
      throw new Error('アクセス権がありません');
    }
    if (!id) {
      throw new Error('予約IDが指定されていません');
    }
    const text = String(memo == null ? '' : memo).trim();
    if (text.length > STAFF_MEMO_MAX_LENGTH) {
      throw new Error(`スタッフメモは${STAFF_MEMO_MAX_LENGTH}文字以内で入力してください`);
    }

    const updated = withReservationLock_(() => {
      const reservation = SheetService.getReservationById(id);
      if (!reservation) {
        throw new Error(`予約ID ${id} が見つかりません`);
      }
      SheetService.updateReservation(id, { 'スタッフメモ': text });
      const next = Object.assign({}, reservation, { 'スタッフメモ': text });
      if (reservation['ステータス'] === '確定' && reservation['カレンダーイベントID']) {
        try {
          CalendarService.updateEventDescription(reservation['カレンダーイベントID'], buildEventDescription_(next));
        } catch (calendarErr) {
          console.error(`updateReservationStaffMemo: カレンダーの予定の説明更新に失敗しました（予約ID ${id}）`, calendarErr);
        }
      }
      return next;
    });
    return { success: true, reservation: JSON.parse(JSON.stringify(updated)) };
  } catch (err) {
    console.error('updateReservationStaffMemo failed', err);
    return { success: false, error: String(err.message || err) };
  }
}

function cancelReservation(id, sessionToken) {
  try {
    if (!isAuthorizedAdmin_(sessionToken)) {
      throw new Error('アクセス権がありません');
    }
    if (!id) {
      throw new Error('予約IDが指定されていません（画面を再読み込みしてもう一度お試しください）');
    }

    const lockResult = withReservationLock_(() => {
      const reservation = SheetService.getReservationById(id);
      if (!reservation) {
        throw new Error(`予約ID ${id} が見つかりません`);
      }
      if (reservation['ステータス'] === 'キャンセル') {
        // 既にキャンセル済みの予約への二重操作（パネルの連打・再読み込み等）で
        // LINE/Discordへの二重通知が飛ぶのを防ぐため、何もせず成功を返す
        console.warn(`cancelReservation: 予約ID ${id} は既にキャンセル済みのため、処理をスキップします`);
        return { alreadyProcessed: true };
      }
      const wasConfirmed = reservation['ステータス'] === '確定';

      SheetService.updateReservation(id, { 'ステータス': 'キャンセル' });

      if (wasConfirmed && reservation['カレンダーイベントID']) {
        try {
          CalendarService.deleteEvent(reservation['カレンダーイベントID']);
        } catch (calendarErr) {
          console.error(`cancelReservation: カレンダーの予定削除に失敗しました（予約ID ${id}）`, calendarErr);
          NotifyService.send(`⚠️ カレンダーの予定削除に失敗しました（予約ID ${id}）。手動で削除してください。\nエラー: ${calendarErr}`);
        }
      }

      return { reservation: reservation, wasConfirmed: wasConfirmed };
    });

    if (lockResult.alreadyProcessed) {
      return { success: true };
    }
    const reservation = lockResult.reservation;
    const wasConfirmed = lockResult.wasConfirmed;

    NotifyService.send(buildCancelledMessage_(reservation, wasConfirmed));

    const userId = reservation['LINE UserId'];
    if (userId) {
      const lineOk = LineService.pushCancellation(userId, reservation, wasConfirmed);
      if (!lineOk) {
        NotifyService.send(`⚠️ LINEキャンセル通知の送信に失敗しました（予約ID ${id}）。お客様に電話等で確認をお願いします。`);
      }
    } else {
      console.warn(`cancelReservation: LINE UserIdが空のためキャンセル通知を送信できません（予約ID ${id}）`);
    }

    return { success: true };
  } catch (err) {
    console.error('cancelReservation failed', err);
    return { success: false, error: String(err) };
  }
}

// 管理画面から、電話・店頭・SNSなどで受けた予約をスタッフが直接登録する（管理者のみ）。
// 「確定」で登録した場合は承認と同じ処理（カレンダー登録・Discord通知・確定メール）をそのまま行う。
// 「仮予約」の場合はDiscordにだけ通知する（仮予約受付メールは「LINEでご連絡します」という文面のため送らない）
function createReservationByAdmin(data, sessionToken) {
  try {
    if (!isAuthorizedAdmin_(sessionToken)) {
      throw new Error('アクセス権がありません');
    }
    const input = data || {};
    const status = input.status === '仮予約' ? '仮予約' : '確定';
    const datetime = String(input.datetime || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(datetime)) {
      throw new Error('予約日時を正しく入力してください');
    }
    const headcount = Number(input.headcount);
    if (!isValidHeadcount_(headcount)) {
      throw new Error(`人数を正しく入力してください（1〜${MAX_HEADCOUNT}名）`);
    }
    const name = String(input.name || '').trim();
    if (!name) {
      throw new Error('氏名を入力してください');
    }
    const email = normalizeEmail_(input.email);
    if (email && !isValidEmail_(email)) {
      throw new Error('メールアドレスの形式が正しくありません');
    }

    const reservationData = {
      datetime: datetime.length === 16 ? datetime + ':00' : datetime,
      headcount: headcount,
      space: String(input.space || '').trim(),
      drink: String(input.drink || '').trim(),
      usageHistory: String(input.usageHistory || '').trim(),
      name: name,
      phone: String(input.phone || '').trim(),
      email: email,
      note: String(input.note || '').trim(),
      staffMemo: String(input.staffMemo || '').trim().slice(0, STAFF_MEMO_MAX_LENGTH),
      userId: ''
    };
    const id = withReservationLock_(() => SheetService.addProvisionalReservation(reservationData));

    let error = null;
    if (status === '確定') {
      const approveResult = approveReservation(id, {});
      if (!approveResult.success) {
        error = `予約は仮予約として登録されましたが、確定処理に失敗しました。一覧から「承認して確定」をやり直してください（${approveResult.error}）`;
      }
    } else {
      NotifyService.send('【管理画面から追加】' + buildProvisionalMessage_(id, reservationData, getWebAppUrl_() + '?page=approval&id=' + id));
    }

    // google.script.runはDateオブジェクトを返せないため、JSONを経由して文字列に変換する
    const reservation = JSON.parse(JSON.stringify(SheetService.getReservationById(id)));
    return error ? { success: false, error: error, reservation: reservation } : { success: true, reservation: reservation };
  } catch (err) {
    console.error('createReservationByAdmin failed', err);
    return { success: false, error: String(err.message || err) };
  }
}

// 予約日時をお客様・スタッフ向けに分かりやすい表記に変換する（Dateオブジェクト・ISO文字列どちらにも対応）
function formatDateTimeForDisplay_(value) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (isNaN(date.getTime())) return String(value);
  const dows = ['日', '月', '火', '水', '木', '金', '土'];
  const hh = String(date.getHours()).padStart(2, '0');
  const mi = String(date.getMinutes()).padStart(2, '0');
  return `${date.getMonth() + 1}月${date.getDate()}日(${dows[date.getDay()]}) ${hh}:${mi}`;
}

function buildProvisionalMessage_(id, data, approvalUrl) {
  return [
    '新規予約リクエストがありました',
    `日時: ${data.datetime ? formatDateTimeForDisplay_(data.datetime) : '未入力'}`,
    `人数: ${data.headcount ? data.headcount + '名' : '未入力'}`,
    `スペース: ${data.space || '未入力'}`,
    ...buildCharterPriceLines_(data.space, data.datetime),
    `飲み放題: ${data.drink || '未入力'}`,
    `ご利用履歴: ${data.usageHistory || '未入力'}`,
    `氏名: ${data.name || '未入力'}`,
    `備考: ${data.note || 'なし'}`,
    `承認画面: ${approvalUrl}`
  ].join('\n');
}

function buildConfirmedMessage_(reservation) {
  return [
    '予約が確定しました',
    `日時: ${formatDateTimeForDisplay_(reservation['予約日時'])}`,
    `人数: ${reservation['人数'] || ''}名`,
    `スペース: ${reservation['スペース'] || ''}`,
    ...buildCharterPriceLines_(reservation['スペース'], reservation['予約日時']),
    `飲み放題: ${reservation['飲み放題'] || ''}`,
    `氏名: ${reservation['氏名（カタカナ）'] || ''}`
  ].join('\n');
}

function buildCancelledMessage_(reservation, wasConfirmed) {
  return [
    wasConfirmed ? '確定済みの予約がキャンセルされました' : '仮予約が却下されました',
    `日時: ${formatDateTimeForDisplay_(reservation['予約日時'])}`,
    `人数: ${reservation['人数'] || ''}名`,
    `スペース: ${reservation['スペース'] || ''}`,
    `氏名: ${reservation['氏名（カタカナ）'] || ''}`
  ].join('\n');
}

// メールアドレスが指定されている場合のみ送信する。失敗しても呼び出し元の処理は継続させる
function sendEmail_(to, subject, body) {
  if (!to) return;
  checkEmailQuota_();
  try {
    MailApp.sendEmail({ to: to, subject: subject, body: body, name: 'oO SPACE' });
  } catch (err) {
    console.error(`sendEmail_: メール送信に失敗しました（宛先 ${to}）`, err);
    NotifyService.send(`⚠️ メール送信に失敗しました（件名: ${subject}）\nエラー: ${err}`);
  }
}

// メール送信の1日あたりの残りクォータが少なくなっていたら、1日1回だけDiscordへ警告する
// （GASのMailAppには1日あたりの送信上限があり、超えると以降のメールが送れなくなるため）
function checkEmailQuota_() {
  try {
    const remaining = MailApp.getRemainingDailyQuota();
    const threshold = 20;
    if (remaining >= threshold) return;

    const props = PropertiesService.getScriptProperties();
    const today = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
    if (props.getProperty('EMAIL_QUOTA_ALERT_DATE') === today) return;

    NotifyService.send(`⚠️ メール送信の残りクォータが少なくなっています（残り${remaining}件）。本日分のメールが送信できなくなる可能性があります。`);
    props.setProperty('EMAIL_QUOTA_ALERT_DATE', today);
  } catch (err) {
    console.error('checkEmailQuota_ failed', err);
  }
}

function buildProvisionalEmailBody_(data) {
  return [
    'この度はご予約のお申し込みをいただき、誠にありがとうございます。',
    '内容を確認のうえ、担当者よりLINEにてご連絡いたします。',
    '',
    `日時: ${data.datetime ? formatDateTimeForDisplay_(data.datetime) : '未入力'}`,
    `人数: ${data.headcount ? data.headcount + '名' : '未入力'}`,
    `スペース: ${data.space || '未入力'}`,
    ...buildCharterPriceLines_(data.space, data.datetime),
    `飲み放題: ${data.drink || '未入力'}`,
    '',
    'ご不明な点がございましたら店舗までお問い合わせください。'
  ].join('\n');
}

function buildConfirmedEmailBody_(reservation) {
  return [
    'ご予約が確定いたしました。',
    '',
    `日時: ${formatDateTimeForDisplay_(reservation['予約日時'])}`,
    `人数: ${reservation['人数'] || ''}名`,
    `スペース: ${reservation['スペース'] || ''}`,
    ...buildCharterPriceLines_(reservation['スペース'], reservation['予約日時']),
    `飲み放題: ${reservation['飲み放題'] || ''}`,
    '',
    'キャンセルをご希望の場合は、LINE公式アカウントのメッセージにてお知らせください。',
    '',
    '当日のご来店を心よりお待ちしております。'
  ].join('\n');
}

function jsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// HtmlServiceテンプレート内でJSONをscriptタグに安全に埋め込むためのヘルパー
function toSafeJson_(obj) {
  return JSON.stringify(obj === undefined ? null : obj).replace(/</g, '\\u003c');
}

// 設定診断用: スクリプトプロパティが一通り設定され、実際にアクセスできるかをまとめて確認する。
// アカウント移行・引き継ぎのたびに「あれ、動かない」の切り分けを早くするため、
// GASエディタの関数選択プルダウンから checkConfig を直接実行できるようにしてある
// （ADMIN_EMAILSなどの設定内容を返すため、Webアプリ経由の呼び出しは拒否する）
function checkConfig() {
  assertEditorRun_('checkConfig');
  const props = PropertiesService.getScriptProperties();
  const lines = [];

  function report(label, ok, detail) {
    lines.push(`${ok ? '✅' : '❌'} ${label}${detail ? `: ${detail}` : ''}`);
  }

  const spreadsheetId = props.getProperty('SPREADSHEET_ID');
  report('SPREADSHEET_ID', !!spreadsheetId);
  if (spreadsheetId) {
    try {
      const ss = SpreadsheetApp.openById(spreadsheetId);
      report('  → スプレッドシートを開けるか', true, ss.getName());
    } catch (err) {
      report('  → スプレッドシートを開けるか', false, String(err));
    }
  }

  const calendarId = props.getProperty('CALENDAR_ID');
  report('CALENDAR_ID', !!calendarId);
  if (calendarId) {
    try {
      const cal = CalendarApp.getCalendarById(calendarId);
      report('  → カレンダーにアクセスできるか', !!cal, cal ? cal.getName() : '見つかりません（IDが間違っているか、共有権限がない可能性）');
    } catch (err) {
      report('  → カレンダーにアクセスできるか', false, String(err));
    }
  }

  const discordUrl = props.getProperty('DISCORD_WEBHOOK_URL');
  const slackUrl = props.getProperty('SLACK_WEBHOOK_URL');
  report('DISCORD_WEBHOOK_URL または SLACK_WEBHOOK_URL', !!(discordUrl || slackUrl));

  const adminEmails = props.getProperty('ADMIN_EMAILS');
  report('ADMIN_EMAILS', !!adminEmails, adminEmails || '（未設定だと管理者画面に誰も入れず、通知失敗時のフォールバックメールも届きません）');

  const longLogin = props.getProperty('LONG_LOGIN_EMAILS');
  if (longLogin) {
    const unregistered = longLogin.split(',').map((s) => s.trim()).filter((e) => e && !getRoleForEmail_(e));
    report('LONG_LOGIN_EMAILS（無期限ログイン）', unregistered.length === 0, unregistered.length
      ? `${longLogin}（${unregistered.join(', ')} はADMIN_EMAILS/VIEWER_EMAILSに未登録のため入れません）`
      : longLogin);
  }

  const webAppUrl = (props.getProperty('WEB_APP_URL') || '').trim().split('?')[0];
  if (!webAppUrl) {
    report('WEB_APP_URL', false, `未設定（代わりに ${getWebAppUrl_()} を使います。社外の人がログインリンク・承認リンクを開けない恐れがあるため、デプロイを管理画面に表示される「ウェブアプリ」のURLを設定してください）`);
  } else {
    report('WEB_APP_URL', WEB_APP_URL_PATTERN.test(webAppUrl), WEB_APP_URL_PATTERN.test(webAppUrl)
      ? webAppUrl
      : `${webAppUrl}（https://script.google.com/macros/s/〜/exec の形式ではありません。/a/macros/〜 や /dev のURLは社外の人が開けません）`);
  }

  const lineToken = props.getProperty('LINE_CHANNEL_ACCESS_TOKEN');
  const lineId = props.getProperty('LINE_CHANNEL_ID');
  const lineSecret = props.getProperty('LINE_CHANNEL_SECRET');
  const hasLineCreds = !!(lineToken || (lineId && lineSecret));
  report('LINE認証情報（LINE_CHANNEL_ACCESS_TOKEN、またはLINE_CHANNEL_ID+LINE_CHANNEL_SECRET）', hasLineCreds);
  if (hasLineCreds) {
    report('  → LINEアクセストークンを実際に取得できるか', LineService.debugConnection());
  }

  const report_ = lines.join('\n');
  console.log(report_);
  return report_;
}

