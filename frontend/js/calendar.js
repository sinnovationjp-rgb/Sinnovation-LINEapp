// Step1（日時・人数・時間）の状態と、GAS_ENDPOINT_URL未設定時のダミー空き状況フォールバック
const reserveState = {
  dateISO: null,
  dateLabel: null,
  people: null,
  time: null,
  space: null,
  loungeUsage: '通常利用',
  drink: 'あり',
  usageHistory: '初めて'
};

// 'yyyy-MM-dd' → その日の確定済みラウンジ貸切の時間帯 [{ start, end }]（0時からの分数）。reserve-form.jsが参照する
const charterMap = {};

// 予約できる開始時刻（15:00〜21:00の30分刻み。gas/Code.jsのRESERVATION_TIMESと同じ）
const RESERVATION_TIMES = [];
for (let minutes = 15 * 60; minutes <= 21 * 60; minutes += 30) {
  RESERVATION_TIMES.push(`${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`);
}

// 'yyyy-MM-dd' → 管理画面で「時間変更」にした日の、予約できる開始時刻。載っていない日はRESERVATION_TIMESすべて
const timesMap = {};

// 1件の予約で選べる人数の上限（gas/Code.jsのMAX_HEADCOUNTと同じ）
const MAX_HEADCOUNT = 40;

function getDummyAvailability() {
  const today = new Date();
  const data = [];
  // GAS側（gas/Code.jsのBOOKING_MONTHS_AHEAD）と同じく3か月先まで
  const lastDate = new Date(today.getFullYear(), today.getMonth() + 3, today.getDate());
  for (let i = 0; new Date(today.getFullYear(), today.getMonth(), today.getDate() + i) <= lastDate; i++) {
    const date = new Date(today);
    date.setDate(today.getDate() + i);
    const dateStr = date.toISOString().slice(0, 10);
    const closed = date.getDay() === 0;
    data.push({ date: dateStr, available: !closed && i % 3 !== 0, closed: closed });
  }
  return data;
}

async function fetchAvailability() {
  if (!GAS_ENDPOINT_URL) {
    console.warn('GAS_ENDPOINT_URLが未設定のためダミーデータで動作します');
    return getDummyAvailability();
  }
  try {
    const res = await fetch(GAS_ENDPOINT_URL);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } catch (err) {
    console.error('空き状況の取得に失敗しました。ダミーデータで表示します', err);
    return getDummyAvailability();
  }
}

function isoDate(year, month, day) {
  const mm = String(month + 1).padStart(2, '0');
  const dd = String(day).padStart(2, '0');
  return `${year}-${mm}-${dd}`;
}

document.addEventListener('DOMContentLoaded', async () => {
  const dows = ['日', '月', '火', '水', '木', '金', '土'];
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const calMonthEl = document.getElementById('cal-month');
  const calGridEl = document.getElementById('cal-grid');
  const calPrevBtn = document.getElementById('cal-prev');
  const calNextBtn = document.getElementById('cal-next');

  const availability = await fetchAvailability();
  const availabilityMap = {};
  const closedMap = {};
  availability.forEach(({ date, available, closed, closedReason, charters, times }) => {
    availabilityMap[date] = available;
    if (Array.isArray(times)) timesMap[date] = times;
    if (Array.isArray(charters) && charters.length) charterMap[date] = charters;
    if (closed) closedMap[date] = closedReason || '定休日';
  });
  const maxDate = availability.length
    ? new Date(availability[availability.length - 1].date + 'T00:00:00')
    : today;

  let viewYear = today.getFullYear();
  let viewMonth = today.getMonth();

  function renderMonth() {
    if (!calGridEl) return;
    if (calMonthEl) calMonthEl.textContent = `${viewYear}年${viewMonth + 1}月`;

    const isCurrentMonth = viewYear === today.getFullYear() && viewMonth === today.getMonth();
    const isMaxMonth = viewYear === maxDate.getFullYear() && viewMonth === maxDate.getMonth();
    if (calPrevBtn) calPrevBtn.disabled = isCurrentMonth;
    if (calNextBtn) calNextBtn.disabled = isMaxMonth;

    calGridEl.innerHTML = '';
    dows.forEach((d, i) => {
      const el = document.createElement('div');
      el.className = 'cal-dow' + (i === 0 ? ' is-sun' : i === 6 ? ' is-sat' : '');
      el.textContent = d;
      calGridEl.appendChild(el);
    });

    const firstDow = new Date(viewYear, viewMonth, 1).getDay();
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    for (let i = 0; i < firstDow; i++) {
      calGridEl.appendChild(document.createElement('div'));
    }

    for (let day = 1; day <= daysInMonth; day++) {
      const cellDate = new Date(viewYear, viewMonth, day);
      const dateStr = isoDate(viewYear, viewMonth, day);
      const isOutOfRange = cellDate < today || cellDate > maxDate;
      const available = availabilityMap[dateStr];
      // 休みはサーバーの判定（日曜・祝日・年末年始・管理画面で設定した休み）に従う。
      // 管理画面で日曜を「通常営業」にした日もあるため、日曜を決め打ちで休みにするのはサーバーの判定がない日付だけ
      const isClosed = !isOutOfRange && (dateStr in closedMap || (!(dateStr in availabilityMap) && cellDate.getDay() === 0));

      const cell = document.createElement('div');
      const cellIsAvailable = !isOutOfRange && !isClosed && available === true;
      cell.className = 'cal-cell' + (isClosed ? ' is-closed' : isOutOfRange || !cellIsAvailable ? ' is-past' : ' is-available');
      cell.innerHTML = `<span class="cal-num">${day}</span><span class="cal-mark">${isClosed ? '休' : cellIsAvailable ? '○' : '－'}</span>`;
      if (isClosed) cell.title = closedMap[dateStr] || '定休日';

      if (cellIsAvailable) {
        if (dateStr === reserveState.dateISO) cell.classList.add('is-selected');
        cell.addEventListener('click', () => {
          document.querySelectorAll('.cal-cell.is-selected').forEach((el) => el.classList.remove('is-selected'));
          cell.classList.add('is-selected');
          reserveState.dateISO = dateStr;
          reserveState.dateLabel = `${viewMonth + 1}/${day}(${dows[cellDate.getDay()]})`;
          renderTimeOptions();
          updateStep1Ready();
        });
      }
      calGridEl.appendChild(cell);
    }
  }

  calPrevBtn?.addEventListener('click', () => {
    viewMonth -= 1;
    if (viewMonth < 0) { viewMonth = 11; viewYear -= 1; }
    renderMonth();
  });
  calNextBtn?.addEventListener('click', () => {
    viewMonth += 1;
    if (viewMonth > 11) { viewMonth = 0; viewYear += 1; }
    renderMonth();
  });

  renderMonth();

  const peopleSelect = document.getElementById('people-select');
  if (peopleSelect) {
    for (let n = 1; n <= MAX_HEADCOUNT; n++) {
      peopleSelect.add(new Option(`${n}名`, String(n)));
    }
    peopleSelect.addEventListener('change', () => {
      reserveState.people = Number(peopleSelect.value) || null;
      updateStep1Ready();
    });
  }

  const timeSelect = document.getElementById('time-select');
  // 選んだ日の予約できる時間だけを並べる（時間変更の日は一部だけ）。選んでいた時間がなくなったら選び直してもらう
  function renderTimeOptions() {
    if (!timeSelect) return;
    const times = timesMap[reserveState.dateISO] || RESERVATION_TIMES;
    while (timeSelect.options.length > 1) timeSelect.remove(1);
    times.forEach((t) => timeSelect.add(new Option(t, t)));
    if (reserveState.time && times.includes(reserveState.time)) {
      timeSelect.value = reserveState.time;
    } else {
      timeSelect.value = '';
      reserveState.time = null;
    }
  }
  if (timeSelect) {
    renderTimeOptions();
    timeSelect.addEventListener('change', () => {
      reserveState.time = timeSelect.value || null;
      updateStep1Ready();
    });
  }
});

function updateStep1Ready() {
  const btn = document.getElementById('step1-next');
  if (!btn) return;
  const ready = reserveState.dateISO && reserveState.people && reserveState.time;
  btn.toggleAttribute('disabled', !ready);
}
