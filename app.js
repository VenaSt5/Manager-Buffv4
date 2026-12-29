// --- ВАЖНО: Убедитесь, что в index.html вы добавили скрипты Firebase и firebaseConfig ---
// Переменная db создается в index.html и доступна здесь глобально

let playersList = [];
let currentFilter = "Все";
let editingRowId = null;
let notifiedPlayers = {}; // Храним, кому уже показали уведомление
let lastSnapshot = null; // снимок очереди до последнего действия (для отмены)
let snapshotLocked = false; // если true — applyBuff не перезаписывает снимок

window.addEventListener('beforeunload', () => {
    localStorage.setItem('scrollPosition', window.scrollY);
});

function getTodayStr() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

async function init() {
     // --- ПРОВЕРКА СОХРАНЕННОЙ ВКЛАДКИ ---
    const savedTab = localStorage.getItem('currentTab') || 'manager';
    switchTab(savedTab); // Восстанавливаем вкладку при загрузке

    const dateInput = document.getElementById('add-date');
    if (dateInput) {
        const todayStr = getTodayStr();
        dateInput.value = todayStr;
        dateInput.max = todayStr;
    }
    toggleTimeInput();

    // Восстанавливаем сохраненный фильтр типа
    const savedFilter = localStorage.getItem('queueFilter') || 'Все';
    const filterRadio = document.querySelector(`input[name="filter-type"][value="${savedFilter}"]`);
    if (filterRadio) {
        filterRadio.checked = true;
        currentFilter = savedFilter;
    }

    await refreshUI();
    
    document.getElementById('add-form').addEventListener('submit', addQueueItem);

    const savedSearch = localStorage.getItem('queueSearch') || '';
    const qs = document.getElementById('queue-search');
    if (qs && savedSearch) {
        qs.value = savedSearch;
    }
    
    const searchInput = document.getElementById('player-search');
    const dropdown = document.getElementById('player-dropdown');
    const hiddenInput = document.getElementById('selected-player-value');
    
    searchInput.addEventListener('focus', () => {
        renderDropdown(playersList);
    });

    searchInput.addEventListener('input', (e) => {
        const val = e.target.value.toLowerCase();
        hiddenInput.value = "";
        
        const filtered = playersList.filter(p => p.toLowerCase().includes(val));
        renderDropdown(filtered);
    });

    let playerDropdownIndex = -1;
    searchInput.addEventListener('keydown', (e) => {
        if (!dropdown.classList.contains('active')) return;
        const items = dropdown.querySelectorAll('.dropdown-item');
        if (!items.length) return;

        if (e.key === 'ArrowDown') {
            e.preventDefault();
            playerDropdownIndex = (playerDropdownIndex + 1) % items.length;
            items.forEach((el, i) => el.classList.toggle('highlighted', i === playerDropdownIndex));
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            playerDropdownIndex = (playerDropdownIndex - 1 + items.length) % items.length;
            items.forEach((el, i) => el.classList.toggle('highlighted', i === playerDropdownIndex));
        } else if (e.key === 'Enter') {
            e.preventDefault();
            if (playerDropdownIndex >= 0 && items[playerDropdownIndex]) {
                items[playerDropdownIndex].click();
                playerDropdownIndex = -1;
            }
        }
    });
    
    function renderDropdown(list) {
        playerDropdownIndex = -1; // <-- сброс при новом рендере
        if (list.length === 0) {
            dropdown.innerHTML = '<div class="dropdown-item" style="color:#999; cursor:default;">Ничего не найдено</div>';
        } else {
            dropdown.innerHTML = list.map(p => `<div class="dropdown-item" onclick="selectPlayer('${p.replace(/'/g, "\\'")}')">${p}</div>`).join('');
        }
        dropdown.classList.add('active');
    }

    document.addEventListener('click', (e) => {
        if (e.target !== searchInput && !dropdown.contains(e.target)) {
            dropdown.classList.remove('active');
        }
        if (!e.target.classList.contains('sender-input') && !e.target.closest('.sender-dropdown')) {
            document.querySelectorAll('.sender-dropdown').forEach(el => el.classList.remove('active'));
        }
    });

    document.querySelectorAll('input[name="filter-type"]').forEach(radio => {
        radio.addEventListener('change', (e) => {
            currentFilter = e.target.value;
            localStorage.setItem('queueFilter', currentFilter);
            loadQueue();
        });
    });

    // Восстанавливаем позицию скролла
    const savedScroll = localStorage.getItem('scrollPosition');
    if (savedScroll) {
        window.scrollTo(0, parseInt(savedScroll));
    }
    document.body.style.visibility = 'visible'; // показываем страницу

}

window.selectPlayer = function(name) {
    document.getElementById('player-search').value = name;
    document.getElementById('selected-player-value').value = name;
    document.getElementById('player-dropdown').classList.remove('active');
};

async function refreshUI() {
    await Promise.all([loadPlayers(), loadQueue(), loadHistory()]);
}

// Загрузка игроков из Firebase (коллекция players)
async function loadPlayers() {
    try {
        const snapshot = await db.collection('players').get(); 
        playersList = snapshot.docs.map(doc => doc.data().name);
        
        // Сортируем: сначала английские буквы, потом русские
        playersList.sort((a, b) => {
            const charA = a.trim().charAt(0).toLowerCase();
            const charB = b.trim().charAt(0).toLowerCase();
            
            const isLatinA = /[a-z]/.test(charA);
            const isLatinB = /[a-z]/.test(charB);
            
            if (isLatinA && !isLatinB) return -1;
            if (!isLatinA && isLatinB) return 1;
            
            return a.localeCompare(b, undefined, { sensitivity: 'base' });
        });
    } catch (error) {
        console.error("Ошибка загрузки игроков:", error);
    }
}

// Добавление в очередь (коллекция queue)
async function addQueueItem(e) {
    e.preventDefault();
    const type = document.querySelector('input[name="add-type"]:checked').value;
    const days = parseInt(document.getElementById('add-days').value);
    const playerName = document.getElementById('selected-player-value').value;
    const timeMode = document.querySelector('input[name="time-mode"]:checked').value;

    if (!playerName) {
        alert("Пожалуйста, выберите игрока из выпадающего списка!");
        return;
    }

    let start_date, start_time;

    if (timeMode === 'now') {
        const now = new Date();
        start_date = getTodayStr();
        start_time = now.toTimeString().split(' ')[0];
    } else {
        start_date = document.getElementById('add-date').value;
        start_time = document.getElementById('add-time').value;
        if (!start_date || !start_time) {
            alert("Укажите дату и время старта!");
            return;
        }
    }

    try {
        // Берем ВСЕ записи этого типа
        const snapshot = await db.collection('queue').where('type', '==', type).get();
        
        // Ищем максимальный sort_order среди существующих
        let maxOrder = 0;
        snapshot.forEach(doc => {
            const currentOrder = doc.data().sort_order || 0;
            if (currentOrder > maxOrder) maxOrder = currentOrder;
        });
        
        // Новый номер = максимальный + 1
        const nextOrder = maxOrder + 1;
        

        const addResult = await db.collection('queue').add({
            player_name: playerName,
            type: type,
            start_date: start_date,
            start_time: start_time,
            total_days: days,
            sort_order: nextOrder,
            buff_5: 0, buff_10: 0, buff_15: 0,
            sender_5: null, sender_10: null, sender_15: null
        });
        const newId = addResult.id;

        document.getElementById('add-form').reset();
        document.querySelector('input[name="time-mode"][value="now"]').checked = true;
        toggleTimeInput();
        document.getElementById('player-search').value = "";
        document.getElementById('selected-player-value').value = "";
        
        await logHistory(`Добавлен(а) ${playerName} (${type}) на ${days} дн.`);

        // точечно добавить карточку
        const newRow = { id: newId, player_name: playerName, type, start_date, start_time, total_days: days, sort_order: nextOrder, buff_5: 0, buff_10: 0, buff_15: 0, sender_5: null, sender_10: null, sender_15: null };

        const sectionStroyka = document.getElementById('queue-stroyka');
        const sectionIssledovanie = document.getElementById('queue-issledovanie');
        const list = (type === 'Стройка') ? sectionStroyka.querySelector('.queue-list') : sectionIssledovanie.querySelector('.queue-list');

        const empty = list.querySelector('.empty-text');
        if (empty) empty.remove();

        const num = list.querySelectorAll('.player-card').length + 1;
        const card = createCard(newRow, num);
        list.appendChild(card);
        initDragAndDrop();
        // после list.appendChild(card) и initDragAndDrop()
        setTimeout(() => {
            const bar = document.querySelector(`.player-card[data-id="${newRow.id}"] progress[data-target]`);
            if (bar) {
                const target = bar.getAttribute('data-target');
                if (target) bar.value = parseFloat(target);
            }
        }, 100);
        await loadHistory();
    } catch (error) {
        alert("Ошибка добавления: " + error.message);
    }
}

// Загрузка очереди
async function loadQueue() {
    try {
        // Читаем ВСЕ документы БЕЗ orderBy (чтобы не требовать индекс)
        const snapshot = await db.collection('queue').get();
        
        // Преобразуем в массив
        let data = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));

        // Сортируем массив в JavaScript по sort_order
        data.sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));

        // Пересчитываем номера (1, 2, 3...) и обновляем базу, если есть дыры
        const updatePromises = [];
        data.forEach((row, index) => {
            const newOrder = index + 1;
            if (row.sort_order !== newOrder) {
                row.sort_order = newOrder; // Обновляем локально для отрисовки
                // Обновляем в базе (асинхронно, не блокируя интерфейс)
                updatePromises.push(db.collection('queue').doc(row.id).update({ sort_order: newOrder }));
            }
        });
        
        // Ждем завершения обновлений в базе (можно не ждать, но так надежнее)
        if (updatePromises.length > 0) {
            await Promise.all(updatePromises);
        }

        const sectionStroyka = document.getElementById('queue-stroyka');
        const sectionIssledovanie = document.getElementById('queue-issledovanie');
        
        if (currentFilter === "Стройка") {
            sectionStroyka.style.display = 'block';
            sectionIssledovanie.style.display = 'none';
        } else if (currentFilter === "Исследования") {
            sectionStroyka.style.display = 'none';
            sectionIssledovanie.style.display = 'block';
        } else {
            sectionStroyka.style.display = 'block';
            sectionIssledovanie.style.display = 'block';
        }

        const listStroyka = sectionStroyka.querySelector('.queue-list');
        const listIssledovanie = sectionIssledovanie.querySelector('.queue-list');
        
        listStroyka.innerHTML = '';
        listIssledovanie.innerHTML = '';

        let hasStroyka = false;
        let hasIssledovanie = false;
        let stroykaCount = 0;
        let issledovanieCount = 0;

        data.forEach(row => {
            let num = 0;
            if (row.type === "Стройка") {
                stroykaCount++;
                num = stroykaCount;
            } else {
                issledovanieCount++;
                num = issledovanieCount;
            }
            
            const card = createCard(row, num);
            if (row.type === "Стройка") {
                listStroyka.appendChild(card);
                hasStroyka = true;
            } else if (row.type === "Исследование") {
                listIssledovanie.appendChild(card);
                hasIssledovanie = true;
            }
        });

        if (!hasStroyka) listStroyka.innerHTML = '<p class="empty-text">Нет активных строек.</p>';
        if (!hasIssledovanie) listIssledovanie.innerHTML = '<p class="empty-text">Нет активных исследований.</p>';
        
        setTimeout(() => {
            document.querySelectorAll('progress[data-target]').forEach(bar => {
                const target = bar.getAttribute('data-target');
                if (target) bar.value = parseFloat(target);
            });
        }, 100);
        
        initDragAndDrop();

        const qs = document.getElementById('queue-search');
        if (qs && qs.value) filterQueueByNick(qs.value);

    } catch (error) {
        console.error("Ошибка загрузки очереди:", error);
    }

}

function createCard(row, num) {
    const div = document.createElement('div');
    div.className = 'player-card';
    div.setAttribute('draggable', 'true');
    div.setAttribute('data-id', row.id);
    div.setAttribute('data-num', num);

    if (editingRowId === row.id) {
        const todayStr = new Date().toISOString().split('T')[0];
        div.innerHTML = `
            <div class="edit-row">
                <input type="text" id="edit-name-${row.id}" class="edit-input" value="${row.player_name}" placeholder="Ник">
            </div>
            <div class="edit-row">
                <input type="date" id="edit-date-${row.id}" class="edit-input" value="${row.start_date}" max="${todayStr}">
                <input type="time" id="edit-time-${row.id}" class="edit-input" value="${row.start_time || '00:00'}">
                <input type="number" id="edit-days-${row.id}" class="edit-input" value="${row.total_days}" min="1">
            </div>
            <div class="edit-row" style="justify-content: flex-end; margin-top: 6px;">
                <button class="btn-cancel" onclick="cancelEdit()">Отмена</button>
                <button class="btn-save" onclick="saveEdit('${row.id}')">Сохранить</button>
            </div>
        `;
        return div;
    }

    const startDateTimeStr = `${row.start_date}T${row.start_time || '00:00:00'}`;
    const startDate = new Date(startDateTimeStr);
    const today = new Date();
    
    let diffMs = today - startDate;
    if (diffMs < 0) diffMs = 0;
    
    let passedDays = diffMs / (1000 * 60 * 60 * 24);
    if (passedDays < 0) passedDays = 0;

    const b5 = row.buff_5 || 0;
    const b10 = row.buff_10 || 0;
    const b15 = row.buff_15 || 0;
    
    let rem = Math.max(0, row.total_days - passedDays);
    rem = rem * Math.pow(0.95, b5) * Math.pow(0.90, b10) * Math.pow(0.85, b15);
    rem = Math.round(rem * 100) / 100;

    // --- ПРОВЕРКА ДЛЯ УВЕДОМЛЕНИЯ ---
    if (rem < 11 && rem > 0) {
        const key = `${row.player_name}_${row.type}`;
        const now = Date.now();
        
        // Показываем уведомление, если не показывали за последний час
        if (!notifiedPlayers[key] || (now - notifiedPlayers[key] > 3600000)) {
            notifiedPlayers[key] = now;
            showFinishNotification(row.player_name, row.type, rem);
        }
    }

    // Сколько всего 15% нужно, чтобы дойти до 10.99
    let needTotal = 0;
    if (row.total_days > 10.99) {
        needTotal = Math.ceil(Math.log(10.99 / row.total_days) / Math.log(0.85));
        if (needTotal < 0) needTotal = 0;
    }
    const doneBuffs = b5 + b10 + b15; // или b15, если считать только 15%

    let statusText = "В работе";
    let statusClass = "status-Вработе";
    if (rem < 10.99) {
        statusText = "Закончено";
        statusClass = "status-Закончено";
    } else if (b5 > 0 || b10 > 0 || b15 > 0) {
        statusText = "Ускорено";
        statusClass = "status-Ускорено";
    }

    const progressVal = Math.max(0, Math.min(100, (rem / row.total_days) * 100));
    const currentWho = row.sender_5 || row.sender_10 || row.sender_15 || "";

    const checkboxHtml = selectMode
    ? `<input type="checkbox" class="card-checkbox" onchange="toggleSelect('${row.id}', this.checked)" ${selectedIds.has(row.id) ? 'checked' : ''}>`
    : '';

    div.innerHTML = `
        <div class="player-header">
            <div class="player-info-group">
                <h3 onclick="copyNick('${row.player_name.replace(/'/g, "\\'")}')" style="cursor: pointer;" title="Нажмите, чтобы скопировать ник">
                    ${checkboxHtml}
                    <span class="queue-number">${num}</span> ${row.player_name}
                </h3>
                <span class="player-date-inline">${row.start_date.split('-').reverse().join('.')}</span>
                <span class="status-badge ${statusClass}" id="status-${row.id}">${statusText}</span>
            </div>
            <div>
                <button class="action-btn" onclick="startEdit('${row.id}')" title="Редактировать">✏️</button>
                <button class="action-btn" onclick="clearBuffs('${row.id}', '${row.player_name.replace(/'/g, "\\'")}')" title="Очистить все бафы">🧹</button>
                <button class="action-btn" onclick="deleteRow('${row.id}', '${row.player_name.replace(/'/g, "\\'")}')" title="Удалить">🗑️</button>
            </div>
        </div>
    
        <div class="progress-container">
            <span class="progress-text" id="rem-text-${row.id}">${rem}/${row.total_days} дн.</span>
            <progress id="progress-${row.id}" value="0" max="100" data-target="${progressVal}"></progress>
            <span class="buff-progress" id="buff-progress-${row.id}">${doneBuffs}/${needTotal}</span>
        </div>

        <div class="buff-row">
            ${createBuffGroup('5', b5, row.id)}
            ${createBuffGroup('10', b10, row.id)}
            ${createBuffGroup('15', b15, row.id)}
            
            <div class="sender-wrapper">
                <input type="text" class="sender-input" id="sender-search-${row.id}" value="${currentWho}" placeholder="Кто скинул" autocomplete="off" 
                    onfocus="openSenderDropdown('${row.id}', ${b5}, ${b10}, ${b15})" 
                    oninput="filterSenderDropdown(this.value, '${row.id}')">
                <button class="clear-btn" onclick="clearSender('${row.id}')">X</button>
                <div id="sender-dropdown-${row.id}" class="sender-dropdown dropdown-list"></div>
            </div>
        </div>
    `;
    return div;
}

function createBuffGroup(percent, count, rowId) {
    return `
        <div class="buff-btn-group">
            <button id="buff-${percent}-${rowId}" onclick="applyBuff('${rowId}', '${percent}', 1)">${percent}% - ${count}</button>
            <button class="minus" onclick="applyBuff('${rowId}', '${percent}', -1)">-</button>
        </div>
    `;
}

// Применение бафа (Firebase версия)
async function updateCardStats(rowId, rowData = null) {
    try {
        let row = rowData;
        if (!row) {
            const doc = await db.collection('queue').doc(rowId).get();
            if (!doc.exists) return;
            row = doc.data();
        }

        const card = document.querySelector(`.player-card[data-id="${rowId}"]`);
        if (!card) return;

        const startDateTimeStr = `${row.start_date}T${row.start_time || '00:00:00'}`;
        const startDate = new Date(startDateTimeStr);
        const today = new Date();
        let diffMs = today - startDate;
        if (diffMs < 0) diffMs = 0;
        let passedDays = diffMs / (1000 * 60 * 60 * 24);

        const b5 = row.buff_5 || 0;
        const b10 = row.buff_10 || 0;
        const b15 = row.buff_15 || 0;

        let rem = Math.max(0, row.total_days - passedDays);
        rem = rem * Math.pow(0.95, b5) * Math.pow(0.90, b10) * Math.pow(0.85, b15);
        rem = Math.round(rem * 100) / 100;

        let statusText = "В работе";
        let statusClass = "status-Вработе";
        if (rem < 10.99) {
            statusText = "Закончено";
            statusClass = "status-Закончено";
        } else if (b5 > 0 || b10 > 0 || b15 > 0) {
            statusText = "Ускорено";
            statusClass = "status-Ускорено";
        }

        const progressVal = Math.max(0, Math.min(100, (rem / row.total_days) * 100));

        const remTextEl = card.querySelector(`#rem-text-${rowId}`);
        const progressEl = card.querySelector(`#progress-${rowId}`);
        const statusEl = card.querySelector(`#status-${rowId}`);

        if (remTextEl) remTextEl.textContent = `${rem}/${row.total_days} дн.`;
        if (progressEl) progressEl.value = progressVal;
        if (statusEl) {
            statusEl.textContent = statusText;
            statusEl.className = `status-badge ${statusClass}`;
        }

        const buff5El = card.querySelector(`#buff-5-${rowId}`);
        const buff10El = card.querySelector(`#buff-10-${rowId}`);
        const buff15El = card.querySelector(`#buff-15-${rowId}`);
        if (buff5El) buff5El.textContent = `5% - ${b5}`;
        if (buff10El) buff10El.textContent = `10% - ${b10}`;
        if (buff15El) buff15El.textContent = `15% - ${b15}`;

        const buffProgEl = card.querySelector(`#buff-progress-${rowId}`);
        if (buffProgEl) {
        const doneBuffs = b5 + b10 + b15;
        let needTotal = 0;
        if (row.total_days > 10.99) {
            needTotal = Math.ceil(Math.log(10.99 / row.total_days) / Math.log(0.85));
            if (needTotal < 0) needTotal = 0;
        }
        buffProgEl.textContent = `${doneBuffs}/${needTotal}`;
    }

        const senderInput = card.querySelector(`#sender-search-${rowId}`);
        if (senderInput) {
            const currentWho = row.sender_5 || row.sender_10 || row.sender_15 || "";
            if (document.activeElement !== senderInput) {
                senderInput.value = currentWho;
            }
        }
    } catch (e) { console.error(e); }
}

// Применение бафа (Firebase версия)
async function applyBuff(rowId, percent, delta) {

    const card = document.querySelector(`.player-card[data-id="${rowId}"]`);
    const btns = card ? card.querySelectorAll('.buff-btn-group button') : [];
    btns.forEach(b => b.disabled = true);
    await saveSnapshot(); // <-- ДО удаления

    try {
        const docRef = db.collection('queue').doc(rowId);
        const doc = await docRef.get();
        if (!doc.exists) return;

        const row = doc.data();
        const colBuff = `buff_${percent}`;
        const currentVal = row[colBuff] || 0;
        if (delta < 0 && currentVal <= 0) return;

        let currentWho = row.sender_5 || row.sender_10 || row.sender_15 || "";
        if (!currentWho) {
            const senderInput = document.getElementById(`sender-search-${rowId}`);
            if (senderInput) currentWho = senderInput.value.trim();
        }

        if (currentWho && delta > 0) {
            await docRef.update({
                sender_5: currentWho,
                sender_10: currentWho,
                sender_15: currentWho
            });
        }

        await docRef.update({ [colBuff]: currentVal + delta });
        const updatedRow = { ...row, [colBuff]: currentVal + delta };
        if (currentWho && delta > 0) {
            updatedRow.sender_5 = currentWho;
            updatedRow.sender_10 = currentWho;
            updatedRow.sender_15 = currentWho;
        }



        let otherRows = []; // теперь массив объектов { id, data }
        const otherSnapshot = await db.collection('queue')
            .where('player_name', '==', row.player_name)
            .where('type', '==', row.type)
            .get();
        const otherUpdates = [];
        otherSnapshot.forEach(oDoc => {
            if (oDoc.id !== rowId) {
                const oData = oDoc.data();
                const oVal = oData[colBuff] || 0;
                if (delta < 0 && oVal <= 0) return;

                const updatedOData = { ...oData, [colBuff]: oVal + delta };

                otherRows.push({ id: oDoc.id, data: updatedOData });
                otherUpdates.push(oDoc.ref.update({ [colBuff]: oVal + delta }));
            }
        });
        await Promise.all(otherUpdates);

        let senderRows = []; // массив { id, data }
        if (currentWho && currentWho !== row.player_name) {
            const senderSnapshot = await db.collection('queue')
                .where('player_name', '==', currentWho)
                .where('type', '==', row.type)
                .get();

            const senderUpdates = [];
            senderSnapshot.forEach(sDoc => {
                const sData = sDoc.data();
                const sVal = sData[colBuff] || 0;
                if (delta < 0 && sVal <= 0) return;

                const updatedSData = { ...sData, [colBuff]: sVal + delta };

                senderRows.push({ id: sDoc.id, data: updatedSData });
                senderUpdates.push(sDoc.ref.update({ [colBuff]: sVal + delta }));
            });
            await Promise.all(senderUpdates);
        }

        let logMsg = "";
        if (currentWho) {
            if (delta > 0) logMsg = `${row.player_name} получил(а) ${percent}% от ${currentWho} (${row.type})`;
            else logMsg = `${row.player_name} потерял(а) ${percent}% от ${currentWho} (${row.type})`;
        } else {
            if (delta > 0) logMsg = `${row.player_name} получил(а) ${percent}% (${row.type})`;
            else logMsg = `${row.player_name} потерял(а) ${percent}% (${row.type})`;
        }

        await logHistory(logMsg);
        await updateCardStats(rowId, updatedRow);
        for (const o of otherRows) await updateCardStats(o.id, o.data);
        for (const s of senderRows) await updateCardStats(s.id, s.data);
        await loadHistory();
    } catch (error) {
        console.error("Ошибка при применении бафа:", error);
    } finally {
        btns.forEach(b => b.disabled = false);
    }
}

async function updateSender(rowId, newWho, b5, b10, b15) {
    await db.collection('queue').doc(rowId).update({
        sender_5: newWho || null,
        sender_10: newWho || null,
        sender_15: newWho || null
    });
    await updateCardStats(rowId);
}

async function clearSender(rowId) {
    await db.collection('queue').doc(rowId).update({ sender_5: null, sender_10: null, sender_15: null });
    await updateCardStats(rowId);
}

window.startEdit = function(rowId) {
    editingRowId = rowId;
    const oldCard = document.querySelector(`.player-card[data-id="${rowId}"]`);
    if (!oldCard) return;

    db.collection('queue').doc(rowId).get().then(doc => {
        if (!doc.exists) return;
        const row = { id: rowId, ...doc.data() };

        const numEl = oldCard.querySelector('.queue-number');
        const num = parseInt(oldCard.getAttribute('data-num')) || 0;

        const newCard = createCard(row, num);
        oldCard.replaceWith(newCard); // <-- ДОБАВИТЬ: заменяем карточку на форму

        setTimeout(() => {
            const bar = document.querySelector(`.player-card[data-id="${rowId}"] progress[data-target]`);
            if (bar) {
                const target = bar.getAttribute('data-target');
                if (target) bar.value = parseFloat(target);
            }
        }, 100);

        initDragAndDrop();
    });
};

window.cancelEdit = function() {
    const rowId = editingRowId;
    editingRowId = null;
    if (!rowId) return;

    const oldCard = document.querySelector(`.player-card[data-id="${rowId}"]`);
    if (!oldCard) return;

    db.collection('queue').doc(rowId).get().then(doc => {
        if (!doc.exists) return;
        const row = { id: rowId, ...doc.data() };

        const numEl = oldCard.querySelector('.queue-number');
        const num = parseInt(oldCard.getAttribute('data-num')) || 0;

        const newCard = createCard(row, num);
        oldCard.replaceWith(newCard); // <-- ДОБАВИТЬ: возвращаем обычную карточку

        setTimeout(() => {
            const bar = document.querySelector(`.player-card[data-id="${rowId}"] progress[data-target]`);
            if (bar) {
                const target = bar.getAttribute('data-target');
                if (target) bar.value = parseFloat(target);
            }
        }, 100);

        initDragAndDrop();
    });
};

window.saveEdit = async function(rowId) {
    const newName = document.getElementById(`edit-name-${rowId}`).value.trim();
    const newDate = document.getElementById(`edit-date-${rowId}`).value;
    const newTime = document.getElementById(`edit-time-${rowId}`).value;
    const newDays = parseInt(document.getElementById(`edit-days-${rowId}`).value);

    if (!newName || !newDate || !newDays) {
        alert("Заполните все поля!");
        return;
    }

    snapshotLocked = false;
    await saveSnapshot(); // <-- ДО удаления

    try {
        const docRef = db.collection('queue').doc(rowId);
        const doc = await docRef.get();
        if (!doc.exists) return;
        const oldName = doc.data().player_name;

        await docRef.update({
            player_name: newName,
            start_date: newDate,
            start_time: newTime,
            total_days: newDays
        });

        editingRowId = null;

        // Обновляем только одну карточку
        const oldCard = document.querySelector(`.player-card[data-id="${rowId}"]`);
        if (oldCard) {
            const updatedDoc = await docRef.get();
            const updatedRow = { id: rowId, ...updatedDoc.data() };
            // номер карточки берём из data-num или из .queue-number
            const numEl = oldCard.querySelector('.queue-number');
            const num = parseInt(oldCard.getAttribute('data-num')) || 0;
            const newCard = createCard(updatedRow, num);
            oldCard.replaceWith(newCard);
            initDragAndDrop(); // перевесить обработчики на новую карточку
        }

        setTimeout(() => {
            const bar = document.querySelector(`.player-card[data-id="${rowId}"] progress[data-target]`);
            if (bar) {
                const target = bar.getAttribute('data-target');
                if (target) bar.value = parseFloat(target);
            }
        }, 100);

        let logMsg = `Изменен(а) ${oldName}`;
        if (oldName !== newName) logMsg += ` -> ${newName}`;
        await logHistory(logMsg);
        await loadHistory();
    } catch (error) {
        alert("Ошибка при сохранении: " + error.message);
    }
};

window.copyQueue = async function(type) {
    try {
        const snapshot = await db.collection('queue').where('type', '==', type).orderBy('sort_order', 'asc').get();
        if (snapshot.empty) {
            alert(`Список "${type}" пуст!`);
            return;
        }

        let text = `${type === 'Стройка' ? 'Стройка' : 'Исследования'}\n\n`;
        const markers = ['★']; // Вы можете добавить сюда другие символы, например ['★', '♠', '♥']
        const data = snapshot.docs.map(doc => doc.data());
        
        data.forEach((row, index) => {
            const marker = markers[index % markers.length]; 
            const startDateTimeStr = `${row.start_date}T${row.start_time || '00:00:00'}`;
            const startDate = new Date(startDateTimeStr);
            const today = new Date();
            
            let diffMs = today - startDate;
            if (diffMs < 0) diffMs = 0;
            
            let passedDays = diffMs / (1000 * 60 * 60 * 24);
            
            const b5 = row.buff_5 || 0;
            const b10 = row.buff_10 || 0;
            const b15 = row.buff_15 || 0;
            
            let remDays = Math.max(0, row.total_days - passedDays);
            remDays = remDays * Math.pow(0.95, b5) * Math.pow(0.90, b10) * Math.pow(0.85, b15);
            
            const fullDays = Math.floor(remDays);
            const remainingHours = Math.round((remDays - fullDays) * 24);
            
            let finalDays = fullDays;
            let finalHours = remainingHours;
            if (finalHours === 24) { finalDays += 1; finalHours = 0; }
            
            let timeStr = "";
            if (finalDays > 0) timeStr += `${finalDays}дн. `;
            if (finalHours > 0 || finalDays === 0) timeStr += `${finalHours}ч.`;
            
            text += `${marker} ${row.player_name} — ${timeStr.trim()}\n`;
        });

        await navigator.clipboard.writeText(text);
        showToast("Текст скопирован! Можно вставлять в чат.");
    } catch (err) {
        console.error(err);
        alert("Ошибка при копировании.");
    }
};

function showToast(message) {
    const toast = document.createElement('div');
    toast.textContent = message;
    toast.style.position = 'fixed';
    toast.style.bottom = '20px';
    toast.style.left = '50%';
    toast.style.transform = 'translateX(-50%)';
    toast.style.background = '#333';
    toast.style.color = '#fff';
    toast.style.padding = '10px 20px';
    toast.style.borderRadius = '8px';
    toast.style.zIndex = '1000';
    toast.style.fontSize = '0.9rem';
    toast.style.opacity = '0';
    toast.style.transition = 'opacity 0.3s';
    document.body.appendChild(toast);
    
    setTimeout(() => toast.style.opacity = '1', 10);
    setTimeout(() => {
        toast.style.opacity = '0';
        setTimeout(() => document.body.removeChild(toast), 300);
    }, 2500);
}

async function deleteRow(rowId, playerName) {
    snapshotLocked = false;
    await saveSnapshot(); // одиночное — снимок делается
    await db.collection('queue').doc(rowId).delete();
    await logHistory(`Удален(а) ${playerName}`);

    const card = document.querySelector(`.player-card[data-id="${rowId}"]`);
    if (card) card.remove();

    // Пересчитать номера у оставшихся карточек
    const lists = document.querySelectorAll('.queue-list');
    lists.forEach(list => {
        let n = 0;
        list.querySelectorAll('.player-card').forEach(c => {
            n++;
            const numEl = c.querySelector('.queue-number');
            if (numEl) numEl.textContent = n;
        });
    });

    await loadHistory();
}

async function logHistory(event) {
    try {
        await db.collection('history').add({
            event: event,
            created_at: firebase.firestore.FieldValue.serverTimestamp()
        });
    } catch (error) {
        console.error("Ошибка записи в историю:", error);
    }
}

async function loadHistory() {
    try {
        // Оставляем DESC для истории, чтобы новые события были сверху
        const snapshot = await db.collection('history').orderBy('created_at', 'desc').limit(100).get();
        
        const list = document.getElementById('history-list');
        if (snapshot.empty) {
            list.innerHTML = '<p class="empty-text">История пуста.</p>';
            return;
        }
        
        list.innerHTML = snapshot.docs.map(doc => {
            const h = doc.data();
            let dateObj = h.created_at ? h.created_at.toDate() : new Date();
            
            const optionsDate = { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: 'numeric' };
            const optionsTime = { timeZone: 'Europe/Moscow', hour: '2-digit', minute: '2-digit', second: '2-digit' };
            
            let dateString = dateObj.toLocaleDateString('ru-RU', optionsDate);
            let timeString = dateObj.toLocaleTimeString('ru-RU', optionsTime);
            
            return `<p><span style="color:#9ca3af; font-size:0.75rem;">[${dateString} ${timeString}]</span> ${h.event}</p>`;
        }).join('');
    } catch (error) {
        console.error("Ошибка истории:", error);
    }
}

// --- ЛОГИКА ВЫПАДАЮЩЕГО СПИСКА "КТО СКИНУЛ" ---

window.openSenderDropdown = function(rowId, b5, b10, b15) {
    document.querySelectorAll('.sender-dropdown').forEach(el => el.classList.remove('active'));
    // const input = document.getElementById(`sender-search-${rowId}`);
    // if (input.value) input.value = "";
    renderSenderList(playersList, rowId, b5, b10, b15);
};

window.filterSenderDropdown = function(val, rowId) {
    const input = document.getElementById(`sender-search-${rowId}`);
    if (!input) return;
    const onfocusStr = input.getAttribute('onfocus');
    const match = onfocusStr.match(/openSenderDropdown\('.*?',\s*(\d+),\s*(\d+),\s*(\d+)\)/);
    
    let b5 = 0, b10 = 0, b15 = 0;
    if (match) { b5 = match[1]; b10 = match[2]; b15 = match[3]; }

    const lowerVal = val.toLowerCase();
    const filtered = playersList.filter(p => p.toLowerCase().includes(lowerVal));
    renderSenderList(filtered, rowId, b5, b10, b15);
};

function renderSenderList(list, rowId, b5, b10, b15) {
    const dropdown = document.getElementById(`sender-dropdown-${rowId}`);
    let html = "";
    
    // Сортируем список: сначала английские, потом русские
    const sortedList = [...list].sort((a, b) => {
        const charA = a.trim().charAt(0).toLowerCase();
        const charB = b.trim().charAt(0).toLowerCase();
        
        const isLatinA = /[a-z]/.test(charA);
        const isLatinB = /[a-z]/.test(charB);
        
        if (isLatinA && !isLatinB) return -1;
        if (!isLatinA && isLatinB) return 1;
        
        return a.localeCompare(b, undefined, { sensitivity: 'base' });
    });
    
    if (sortedList.length === 0) {
        html += '<div class="dropdown-item" style="color:#999; cursor:default;">Ничего не найдено</div>';
    } else {
        html += sortedList.map(p => `<div class="dropdown-item" onclick="selectSender('${rowId}', '${p.replace(/'/g, "\\'")}', ${b5}, ${b10}, ${b15})">${p}</div>`).join('');
    }
    
    dropdown.innerHTML = html;
    dropdown.classList.add('active');
}

window.selectSender = function(rowId, name, b5, b10, b15) {
    document.getElementById(`sender-search-${rowId}`).value = name;
    document.getElementById(`sender-dropdown-${rowId}`).classList.remove('active');
    updateSender(rowId, name, b5, b10, b15);
};

// --- ЛОГИКА DRAG & DROP ---
function initDragAndDrop() {
    const cards = document.querySelectorAll('.player-card');
    let draggedCard = null;

    cards.forEach(card => {
        card.addEventListener('dragstart', (e) => {
            draggedCard = card;
            card.classList.add('dragging');
            e.dataTransfer.effectAllowed = 'move';
        });

        card.addEventListener('dragend', () => {
            card.classList.remove('dragging');
            document.querySelectorAll('.player-card').forEach(c => c.classList.remove('drag-over'));
            draggedCard = null;
        });

        card.addEventListener('dragover', (e) => {
            e.preventDefault(); 
            e.dataTransfer.dropEffect = 'move';
            if (card !== draggedCard) card.classList.add('drag-over');
        });

        card.addEventListener('dragleave', () => card.classList.remove('drag-over'));

        card.addEventListener('drop', async (e) => {
            e.preventDefault();
            card.classList.remove('drag-over');

            if (draggedCard && draggedCard.parentNode === card.parentNode) {
                const allCards = Array.from(draggedCard.parentNode.children);
                const draggedIndex = allCards.indexOf(draggedCard);
                const targetIndex = allCards.indexOf(card);

                if (draggedIndex < targetIndex) {
                    card.parentNode.insertBefore(draggedCard, card.nextSibling);
                } else {
                    card.parentNode.insertBefore(draggedCard, card);
                }

                await saveNewOrder(draggedCard.parentNode);
            }
        });
    });
}

async function saveNewOrder(container) {
    const cards = container.querySelectorAll('.player-card');
    const updates = [];

    cards.forEach((card, index) => {
        const editBtn = card.querySelector('.action-btn');
        if (editBtn) {
            const match = editBtn.getAttribute('onclick').match(/startEdit\('(.*?)'\)/);
            if (match) {
                const id = match[1];
                updates.push(db.collection('queue').doc(id).update({ sort_order: index + 1 }));
            }
        }
    });

    await Promise.all(updates);
    await loadQueue();
}

window.switchTab = function(tabId) {
    const currentActive = document.querySelector('.tab-content.active');
    const targetContent = document.getElementById(`tab-${tabId}`);
    const targetBtn = document.querySelector(`.tab-btn[onclick="switchTab('${tabId}')"]`);

    // Если уже открыта эта вкладка — ничего не делаем
    if (currentActive === targetContent) return;

    // 1. Плавно скрываем текущую вкладку
    if (currentActive) {
        currentActive.style.transition = 'opacity 0.25s ease, transform 0.25s ease';
        currentActive.style.opacity = '0';
        currentActive.style.transform = 'translateY(10px)';
        
        setTimeout(() => {
            currentActive.classList.remove('active');
            currentActive.style.opacity = '';
            currentActive.style.transform = '';
            currentActive.style.transition = '';
        }, 250);
    }

    // 2. Через 100мс показываем новую
    setTimeout(() => {
        document.querySelectorAll('.tab-btn').forEach(btn => btn.classList.remove('active'));
        if (targetBtn) targetBtn.classList.add('active');
        
        if (targetContent) {
            targetContent.classList.add('active');
        }
    }, 100);

    // 3. Сохраняем и загружаем данные
    localStorage.setItem('currentTab', tabId);
    
    setTimeout(() => {
        if (tabId === 'stats') loadStats();
        if (tabId === 'manager') {
            const dateInput = document.getElementById('add-date');
            if (dateInput) {
                const todayStr = getTodayStr();
                dateInput.value = todayStr;
                dateInput.max = todayStr;
            }
            loadQueue(); 
        }
        if (tabId === 'alliance') loadAlliance();
    }, 150);
};


async function loadStats() {
    try {
        // 1. Загружаем очередь
        const queueSnapshot = await db.collection('queue').get();
        const queueData = queueSnapshot.docs.map(doc => doc.data());

        // 2. Загружаем всю историю
        const historySnapshot = await db.collection('history').get();
        const historyData = historySnapshot.docs.map(doc => doc.data());

        // --- Блок 1: Очередь ---
        const totalStroyka = queueData.filter(q => q.type === 'Стройка').length;
        const totalIssled = queueData.filter(q => q.type === 'Исследование').length;
        
        document.getElementById('stat-total-queue').textContent = queueData.length;
        document.getElementById('stat-queue-stroyka').textContent = totalStroyka;
        document.getElementById('stat-queue-issled').textContent = totalIssled;

        // --- Блок 2: Статусы ---
        let workCount = 0, buffCount = 0, doneCount = 0;
        
        queueData.forEach(row => {
            const startDate = new Date(`${row.start_date}T${row.start_time || '00:00:00'}`);
            const today = new Date();
            let passedDays = Math.max(0, (today - startDate) / (1000 * 60 * 60 * 24));
            
            const b5 = row.buff_5 || 0, b10 = row.buff_10 || 0, b15 = row.buff_15 || 0;
            let rem = Math.max(0, row.total_days - passedDays);
            rem = rem * Math.pow(0.95, b5) * Math.pow(0.90, b10) * Math.pow(0.85, b15);
            
            if (rem < 10.99) {
                doneCount++;
            } else if (b5 > 0 || b10 > 0 || b15 > 0) {
                buffCount++;
            } else {
                workCount++;
            }
        });

        document.getElementById('stat-status-work').textContent = workCount;
        document.getElementById('stat-status-buff').textContent = buffCount;
        document.getElementById('stat-status-done').textContent = doneCount;

        // --- Блок 3: Активность ---
        if (historyData) {
            document.getElementById('stat-total-history').textContent = historyData.length;
            const buffsCount = historyData.filter(h => h.event && h.event.includes('получил')).length;
            document.getElementById('stat-total-buffs').textContent = buffsCount;
        }

        // --- Блок 4: Топ игроков ---
        const counts = {};
        if (historyData) {
            historyData.forEach(h => {
                // Ищем записи о добавлении в историю
                if (h.event && h.event.includes('Добавлен')) {
                    const match = h.event.match(/Добавлен(?:\(а\))?\s+(.+?)\s+\(/);
                    if (match && match[1]) {
                        const name = match[1].trim();
                        counts[name] = (counts[name] || 0) + 1;
                    }
                }
            });
        }

        // Сортируем по убыванию
        const sortedPlayers = Object.entries(counts).sort((a, b) => b[1] - a[1]);

        const topList = document.getElementById('top-recipients-list');
        if (sortedPlayers.length === 0) {
            topList.innerHTML = '<li>Пока нет записей</li>';
        } else {
            topList.innerHTML = sortedPlayers.map(([name, count], index) => {
                let prefix = '';
                if (index === 0) prefix = '🥇 ';
                else if (index === 1) prefix = '🥈 ';
                else if (index === 2) prefix = '🥉 ';
                
                return `<li>${prefix}<strong>${name}</strong> — ${count} раз(а)</li>`;
            }).join('');
        }

    } catch (error) {
        console.error("Ошибка загрузки статистики:", error);
    }
}

// ==========================================
// БЛОК СОЮЗНИКОВ (FIREBASE ВЕРСИЯ)
// ==========================================

window.loadAlliance = async function() {
    const mode = document.querySelector('input[name="alliance-mode"]:checked').value;
    const container = document.getElementById('alliance-list');
    
    if (!container) return; // Если контейнера нет (например, мы на другой вкладке)

    container.innerHTML = '<p class="empty-text" style="text-align:center; padding: 20px;">Загрузка...</p>';

    try {
        let data = [];
        const collectionName = (mode === 'active') ? 'alliance' : 'departed';
        
        const snapshot = await db.collection(collectionName).get();
        data = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));

        // Сортируем по sort_order
        data.sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));

        const countEl = document.getElementById('alliance-count');
        const countLabel = document.getElementById('alliance-count-label');
        if (countEl) countEl.textContent = data.length;
        if (countLabel) countLabel.textContent = (mode === 'active') ? 'союзников' : 'ушедших';

        container.innerHTML = '';
        if (data.length === 0) {
            container.innerHTML = '<p class="empty-text" style="text-align:center;">Нет данных</p>';
            return;
        }

        data.forEach(row => {
            const card = document.createElement('div');
            card.className = 'alliance-card';
            card.setAttribute('data-id', row.id);
            card.setAttribute('draggable', 'true');
            
            const safeName = row.name || 'Без имени';
            
            if (mode === 'active') {
                card.innerHTML = `
                    <div class="alliance-info">
                        <strong onclick="copyNick('${safeName.replace(/'/g, "\\'")}')" style="cursor: pointer;" title="Нажмите, чтобы скопировать ник">${row.sort_order || '-'}. ${safeName}</strong>
                        <span>Позиция: ${row.position || '-'}</span>
                        <span>Электро: ${row.electro_level || '-'}</span>
                        <span>Спец: ${row.special_forces || 0}%</span>
                        <span>Бафы: ${row.buffs_usage || '-'}</span>
                    </div>
                    <div class="alliance-actions">
                        <button onclick="openEditModal('${row.id}', 'alliance')">✏️</button>
                        <button onclick="deleteAllianceMember('${row.id}', 'alliance', '${safeName.replace(/'/g, "\\'")}')">🗑️</button>
                    </div>
                `;
            } else {
                card.innerHTML = `
                    <div class="alliance-info">
                        <strong onclick="copyNick('${safeName.replace(/'/g, "\\'")}')" style="cursor: pointer;" title="Нажмите, чтобы скопировать ник">${row.sort_order || '-'}. ${safeName}</strong>
                        <span>Позиция: ${row.position || 'R0'}</span>
                        <span>Электро: ${row.electro_level || '-'}</span>
                        <span>Уход: ${row.departure_info || '-'}</span>
                    </div>
                    <div class="alliance-actions">
                        <button onclick="openEditModal('${row.id}', 'departed')">✏️</button>
                        <button onclick="deleteAllianceMember('${row.id}', 'departed', '${safeName.replace(/'/g, "\\'")}')">🗑️</button>
                    </div>
                `;
            }
            container.appendChild(card);
        });

        // Включаем Drag & Drop для союзников
        initAllianceDragAndDrop(mode);
        // Применяем фильтры (только если мы на вкладке союзников)
        if (document.getElementById('alliance-search')) {
            filterAlliance();
        }

    } catch (error) {
        console.error("Ошибка загрузки:", error);
        container.innerHTML = `<p style="color:red; text-align:center;">Ошибка: ${error.message}</p>`;
    }
};

window.openAddModal = function() {
    const mode = document.querySelector('input[name="alliance-mode"]:checked').value;
    document.getElementById('modal-id').value = '';
    document.getElementById('modal-mode').value = mode;
    document.getElementById('modal-title').textContent = mode === 'active' ? 'Добавить союзника' : 'Добавить ушедшего';
    document.getElementById('modal-name').value = '';
    
    if (mode === 'active') {
        document.getElementById('active-fields').style.display = 'block';
        document.getElementById('departed-fields').style.display = 'none';
        document.getElementById('modal-position').value = 'R1';
        document.getElementById('modal-electro').value = '';
        document.getElementById('modal-special').value = '0';
        document.getElementById('modal-buffs').value = 'Знает';
    } else {
        document.getElementById('active-fields').style.display = 'none';
        document.getElementById('departed-fields').style.display = 'block';
        document.getElementById('departed-electro').value = '';
        document.getElementById('departed-info').value = '';
    }
    
    document.getElementById('alliance-modal').classList.add('active');
};

window.openEditModal = async function(id, table) {
    try {
        const doc = await db.collection(table).doc(id).get();
        if (!doc.exists) { alert("Ошибка загрузки"); return; }
        const res = doc.data();

        document.getElementById('modal-id').value = id;
        document.getElementById('modal-mode').value = table;
        document.getElementById('modal-title').textContent = table === 'alliance' ? 'Редактировать' : 'Редактировать ушедшего';
        document.getElementById('modal-name').value = res.name || '';
        
        if (table === 'alliance') {
            document.getElementById('active-fields').style.display = 'block';
            document.getElementById('departed-fields').style.display = 'none';
            
            document.getElementById('modal-position').value = res.position || 'R1';
            document.getElementById('modal-electro').value = res.electro_level || '';
            document.getElementById('modal-special').value = res.special_forces || 0;
            document.getElementById('modal-buffs').value = res.buffs_usage || 'Знает';
        } else {
            document.getElementById('active-fields').style.display = 'none';
            document.getElementById('departed-fields').style.display = 'block';
            
            document.getElementById('departed-position').value = 'R0';
            document.getElementById('departed-electro').value = res.electro_level || '';
            document.getElementById('departed-info').value = res.departure_info || '';
        }

        document.getElementById('alliance-modal').classList.add('active');
    } catch (error) {
        alert("Ошибка: " + error.message);
    }
};

window.saveAllianceMember = async function() {
    const id = document.getElementById('modal-id').value;
    const mode = document.getElementById('modal-mode').value;
    const name = document.getElementById('modal-name').value.trim();
    
    if (!name) { alert("Введите ник!"); return; }

    // ОБЪЯВЛЯЕМ ПЕРЕМЕННУЮ ЗДЕСЬ, ЧТОБЫ ОНА БЫЛА ВИДНА ВЕЗДЕ
    let dataToSave = {};

    try {
        if (mode === 'departed') {
            dataToSave = {
                name: name, 
                position: 'R0', 
                electro_level: document.getElementById('departed-electro').value.trim() || null,
                departure_info: document.getElementById('departed-info').value.trim() || null
            };
            
            if (id) {
                await db.collection('departed').doc(id).update(dataToSave);
            } else {
                await db.collection('departed').add(dataToSave);
                loadAlliance(); 
                closeAllianceModal();
                return;
            }
        } else {
            dataToSave = {
                name: name, 
                position: document.getElementById('modal-position').value,
                electro_level: document.getElementById('modal-electro').value.trim() || null,
                special_forces: parseInt(document.getElementById('modal-special').value) || 0,
                buffs_usage: document.getElementById('modal-buffs').value
            };
            
            if (id) {
                await db.collection('alliance').doc(id).update(dataToSave);
            } else {
                const snapshot = await db.collection('alliance').get();
                let maxOrder = 0;
                snapshot.forEach(doc => {
                    const o = doc.data().sort_order || 0;
                    if (o > maxOrder) maxOrder = o;
                });
                dataToSave.sort_order = maxOrder + 1;
                await db.collection('alliance').add(dataToSave);
                loadAlliance(); 
                closeAllianceModal();
                return;
            }
        }
        
        // --- ТОЧЕЧНОЕ ОБНОВЛЕНИЕ ---
        if (id) {
            const card = document.querySelector(`.alliance-card[data-id="${id}"]`);
            if (card) {
                // Берем старый номер из карточки
                const oldOrder = card.querySelector('strong').textContent.split('.')[0];
                
                if (mode === 'alliance') {
                    card.innerHTML = `
                        <div class="alliance-info">
                            <strong>${dataToSave.sort_order || oldOrder}. ${name}</strong>
                            <span>Позиция: ${dataToSave.position}</span>
                            <span>Электро: ${dataToSave.electro_level || '-'}</span>
                            <span>Спец: ${dataToSave.special_forces}%</span>
                            <span>Бафы: ${dataToSave.buffs_usage}</span>
                        </div>
                        <div class="alliance-actions">
                            <button onclick="openEditModal('${id}', 'alliance')">✏️</button>
                            <button onclick="deleteAllianceMember('${id}', 'alliance', '${name.replace(/'/g, "\\'")}')">🗑️</button>
                        </div>
                    `;
                } else {
                    card.innerHTML = `
                        <div class="alliance-info">
                            <strong>${dataToSave.sort_order || oldOrder}. ${name}</strong>
                            <span>Позиция: ${dataToSave.position}</span>
                            <span>Электро: ${dataToSave.electro_level || '-'}</span>
                            <span>Уход: ${dataToSave.departure_info || '-'}</span>
                        </div>
                        <div class="alliance-actions">
                            <button onclick="openEditModal('${id}', 'departed')">✏️</button>
                            <button onclick="deleteAllianceMember('${id}', 'departed', '${name.replace(/'/g, "\\'")}')">🗑️</button>
                        </div>
                    `;
                }
            }
        }

        closeAllianceModal();
        showToast("Данные сохранены");
    } catch (error) {
        alert("Ошибка: " + error.message);
    }
};

window.deleteAllianceMember = async function(id, table, name = '') {
    if (table === 'alliance') {
        document.getElementById('departure-id').value = id;
        document.getElementById('departure-name').textContent = name;
        document.getElementById('departure-info').value = '';
        document.getElementById('departure-modal').classList.add('active');
    } else {
        document.getElementById('delete-id').value = id;
        document.getElementById('delete-name').textContent = name;
        document.getElementById('delete-modal').classList.add('active');
    }
};

window.closeAllianceModal = function() { document.getElementById('alliance-modal').classList.remove('active'); };
window.closeDepartureModal = function() { document.getElementById('departure-modal').classList.remove('active'); };
window.closeDeleteModal = function() { document.getElementById('delete-modal').classList.remove('active'); };

window.confirmDeparture = async function() {
    const id = document.getElementById('departure-id').value;
    const info = document.getElementById('departure-info').value.trim();
    try {
        const doc = await db.collection('alliance').doc(id).get();
        if (!doc.exists) return;
        const member = doc.data();
        
        await db.collection('departed').add({
            name: member.name,
            position: 'R0',
            electro_level: member.electro_level,
            departure_info: info || null
        });
        
        await db.collection('alliance').doc(id).delete();
        
        closeDepartureModal();
        loadAlliance();
        showToast("Перенесен в ушедшие");
    } catch (error) { alert("Ошибка: " + error.message); }
};

window.confirmDelete = async function() {
    const id = document.getElementById('delete-id').value;
    try {
        await db.collection('departed').doc(id).delete();
        closeDeleteModal();
        loadAlliance();
        showToast("Удален навсегда");
    } catch (error) { alert("Ошибка: " + error.message); }
};

function initAllianceDragAndDrop(mode) {
    const container = document.getElementById('alliance-list');
    if (!container) return;

    const cards = container.querySelectorAll('.alliance-card');
    let draggedCard = null;

    cards.forEach(card => {
        card.addEventListener('dragstart', (e) => {
            draggedCard = card;
            card.classList.add('dragging');
            e.dataTransfer.effectAllowed = 'move';
        });

        card.addEventListener('dragend', () => {
            card.classList.remove('dragging');
            cards.forEach(c => c.classList.remove('drag-over'));
            draggedCard = null;
        });

        card.addEventListener('dragover', (e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            if (card !== draggedCard) card.classList.add('drag-over');
        });

        card.addEventListener('dragleave', () => {
            card.classList.remove('drag-over');
        });

        card.addEventListener('drop', async (e) => {
            e.preventDefault();
            card.classList.remove('drag-over');

            if (draggedCard && draggedCard.parentNode === card.parentNode) {
                const allCards = Array.from(container.children);
                const draggedIndex = allCards.indexOf(draggedCard);
                const targetIndex = allCards.indexOf(card);

                if (draggedIndex < targetIndex) {
                    container.insertBefore(draggedCard, card.nextSibling);
                } else {
                    container.insertBefore(draggedCard, card);
                }

                // Сохраняем новый порядок
                const collectionName = (mode === 'active') ? 'alliance' : 'departed';
                await saveAllianceOrder(collectionName);
            }
        });
    });
}

async function saveAllianceOrder(collectionName) {
    const container = document.getElementById('alliance-list');
    const cards = container.querySelectorAll('.alliance-card');
    const updates = [];

    cards.forEach((card, index) => {
        // Достаем ID из кнопки редактирования
        const editBtn = card.querySelector('.alliance-actions button');
        if (editBtn) {
            const match = editBtn.getAttribute('onclick').match(/openEditModal\('(.*?)'/);
            if (match) {
                const id = match[1];
                updates.push(db.collection(collectionName).doc(id).update({ sort_order: index + 1 }));
                
                // Обновляем номер прямо в карточке (первый элемент <strong>)
                const orderSpan = card.querySelector('.alliance-info strong');
                if (orderSpan) {
                    // Берем имя (все, что после точки и пробела)
                    const name = orderSpan.textContent.split('. ')[1] || '';
                    orderSpan.textContent = `${index + 1}. ${name}`;
                }
            }
        }
    });

    await Promise.all(updates);
    // Убрали loadAlliance() - страница больше не перезагружается
    showToast("Порядок сохранен");
}

window.filterAlliance = function() {
    const searchInput = document.getElementById('alliance-search');
    const filterSelect = document.getElementById('alliance-filter-position');
    if (!searchInput || !filterSelect) return;

    localStorage.setItem('allianceSearch', searchInput.value);
    localStorage.setItem('allianceFilterPos', filterSelect.value);

    const searchText = searchInput.value.toLowerCase();
    const filterPos = filterSelect.value;
    const cards = document.querySelectorAll('.alliance-card');
    let visibleCount = 0;

    cards.forEach(card => {
        const nameElement = card.querySelector('.alliance-info strong');
        const cardName = nameElement ? nameElement.textContent.toLowerCase() : '';
        const infoText = card.textContent || '';
        const posMatch = infoText.match(/Позиция:\s*(R[0-5])/);
        const position = posMatch ? posMatch[1] : '';

        const matchSearch = cardName.includes(searchText);
        const matchPosition = (filterPos === 'all') || (position === filterPos);

        if (matchSearch && matchPosition) {
            card.style.display = 'flex';
            visibleCount++;
        } else {
            card.style.display = 'none';
        }
    });

    const countEl = document.getElementById('alliance-filter-count');
    if (countEl) countEl.textContent = `Найдено: ${visibleCount}`;
};

window.filterQueueByNick = function(val) {
    const search = (val || '').toLowerCase().trim();
    localStorage.setItem('queueSearch', search);

    document.querySelectorAll('.player-card').forEach(card => {
        const nameEl = card.querySelector('h3');
        const name = nameEl ? nameEl.textContent.toLowerCase() : '';
        card.style.display = (!search || name.includes(search)) ? '' : 'none';
    });
};

window.toggleTheme = function() {
    document.body.classList.toggle('dark-mode');
    const isDark = document.body.classList.contains('dark-mode');
    localStorage.setItem('theme', isDark ? 'dark' : 'light');
    document.getElementById('theme-toggle').textContent = isDark ? '☀️' : '🌙';
};

document.addEventListener('DOMContentLoaded', () => {
    // 1. Обработчик Enter для модального окна союзников
    const modal = document.getElementById('alliance-modal');
    if (modal) {
        modal.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') {
                e.preventDefault();
                saveAllianceMember(); // Ваша функция сохранения
            }
        });
    }

    // 2. Восстановление темы при загрузке
    if (localStorage.getItem('theme') === 'dark') {
        document.body.classList.add('dark-mode');
        const btn = document.getElementById('theme-toggle');
        if (btn) btn.textContent = '☀️';
    }
});

function updateDateTime() {
    const now = new Date();
    const el = document.getElementById('current-datetime');
    
    if (el) {
        // Формат: ДД.ММ.ГГГГ ЧЧ:ММ:СС
        const dateStr = now.toLocaleDateString('ru-RU');
        const timeStr = now.toLocaleTimeString('ru-RU');
        el.textContent = `${dateStr} ${timeStr}`;
    }
}

// Принудительная фиксация виджета при скролле (для мобильных)
window.addEventListener('scroll', () => {
    const widget = document.getElementById('top-widgets');
    if (widget) {
        widget.style.top = '15px';
        widget.style.right = '15px';
    }
});

// Запускаем обновление каждую секунду
setInterval(updateDateTime, 1000);
updateDateTime(); // И сразу при загрузке

async function exportQueueToExcel() {
    try {
        showToast("Сбор данных для Excel...");
        
        let queueData = [];
        
        // Загрузка данных (Supabase или Firebase)
        if (typeof supabase !== 'undefined') {
            const { data, error } = await db.from('queue').select('*').order('sort_order', { ascending: true });
            if (error) throw error;
            queueData = data;
        } else {
            const snapshot = await db.collection('queue').get();
            queueData = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
            queueData.sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
        }

        if (!queueData || queueData.length === 0) {
            alert("Очередь пуста!");
            return;
        }

        // Подготовка данных
        const stroykaData = [];
        const issledData = [];

        queueData.forEach(row => {
            const startDate = new Date(`${row.start_date}T${row.start_time || '00:00:00'}`);
            const today = new Date();
            let diffMs = Math.max(0, today - startDate);
            let passedDays = diffMs / (1000 * 60 * 60 * 24);
            
            const b5 = row.buff_5 || 0;
            const b10 = row.buff_10 || 0;
            const b15 = row.buff_15 || 0;
            
            let rem = Math.max(0, row.total_days - passedDays);
            rem = rem * Math.pow(0.95, b5) * Math.pow(0.90, b10) * Math.pow(0.85, b15);
            rem = Math.round(rem * 100) / 100;

            const excelRow = [
                row.player_name,
                row.start_date.split('-').reverse().join('.'),
                row.total_days,
                rem,
                row.sender_5 || row.sender_10 || row.sender_15 || " ",
                b5, b10, b15,
                rem < 10.99 ? "Закончено" : ((b5 > 0 || b10 > 0 || b15 > 0) ? "Ускорено" : "В работе")
            ];

            if (row.type === "Стройка") stroykaData.push(excelRow);
            else if (row.type === "Исследование") issledData.push(excelRow);
        });

        // --- СОЗДАНИЕ ЛИСТА ---
        const wb = XLSX.utils.book_new();
        const wsData = []; // Массив строк для Excel

        // 1. Заголовок таблицы
        const headers = ["Игрок", "Дата старта", "Всего дней", "Осталось", "Кто скинул", "5%", "10%", "15%", "Статус"];
        
        // 2. Строка-разделитель "СТРОЙКА"
        wsData.push(["СТРОЙКА"]); 
        wsData.push(headers); // Заголовки колонок
        
        // 3. Данные Стройки
        stroykaData.forEach(row => wsData.push(row));
        
        // 4. Пустая строка для красоты
        wsData.push([]); 
        
        // 5. Строка-разделитель "ИССЛЕДОВАНИЯ"
        wsData.push(["ИССЛЕДОВАНИЯ"]);
        wsData.push(headers); // Заголовки колонок
        
        // 6. Данные Исследований
        issledData.forEach(row => wsData.push(row));

        // Создаем лист из массива
        const ws = XLSX.utils.aoa_to_sheet(wsData);

        // --- НАСТРОЙКА СТИЛЕЙ ---
        const range = XLSX.utils.decode_range(ws['!ref']);
        
        // Вычисляем индексы ключевых строк
        const stroykaStartRow = 0;
        const stroykaHeadersRow = 1;
        const stroykaDataEndRow = 1 + stroykaData.length; // Последняя строка данных стройки
        const emptyRow = stroykaDataEndRow + 1;
        const issledStartRow = emptyRow + 1; // Строка "ИССЛЕДОВАНИЯ"
        const issledHeadersRow = issledStartRow + 1; // Заголовки колонок для исследований

        for (let R = range.s.r; R <= range.e.r; ++R) {
            for (let C = range.s.c; C <= range.e.c; ++C) {
                const cell = ws[XLSX.utils.encode_cell({ r: R, c: C })];
                if (!cell) continue;

                // Базовый стиль для всех ячеек
                cell.s = {
                    font: { name: "Times New Roman", sz: 14 },
                    alignment: { vertical: "center", horizontal: "left" },
                    border: {
                        top: { style: "thin", color: { rgb: "CCCCCC" } },
                        bottom: { style: "thin", color: { rgb: "CCCCCC" } },
                        left: { style: "thin", color: { rgb: "CCCCCC" } },
                        right: { style: "thin", color: { rgb: "CCCCCC" } }
                    }
                };

                // Стиль для "СТРОЙКА" и "ИССЛЕДОВАНИЯ"
                if (R === stroykaStartRow || R === issledStartRow) {
                    cell.s.font.bold = true;
                    cell.s.font.sz = 14;
                    cell.s.alignment.horizontal = "center";
                    cell.s.fill = { fgColor: { rgb: "FCE7F3" } };
                }
                
                // Стиль для заголовков колонок
                if (R === stroykaHeadersRow || R === issledHeadersRow) {
                    cell.s.font.bold = true;
                    cell.s.fill = { fgColor: { rgb: "FBCFE8" } };
                    cell.s.alignment.horizontal = "center";
                }

                // Красим статусы
                if (C === 8) { // Колонка "Статус"
                    if (cell.v === "Закончено") cell.s.fill = { fgColor: { rgb: "F77AB8" } }; // Зеленый
                    if (cell.v === "Ускорено") cell.s.fill = { fgColor: { rgb: "F397C7" } }; // Синий
                    if (cell.v === "В работе") cell.s.fill = { fgColor: { rgb: "FCC6E4" } }; // Розовый
                }
            }
        }

        // Ширина колонок
        ws['!cols'] = [
            { wch: 25 }, { wch: 20 }, { wch: 20 }, { wch: 20 },
            { wch: 25 }, { wch: 6 }, { wch: 6 }, { wch: 6 }, { wch: 15 }
        ];

        // Объединяем ячейки для заголовков "СТРОЙКА" и "ИССЛЕДОВАНИЯ" (на всю ширину)
        ws['!merges'] = [
            { s: { r: 0, c: 0 }, e: { r: 0, c: 8 } }, // Стройка
            { s: { r: issledStartRow, c: 0 }, e: { r: issledStartRow, c: 8 } } // Исследования
        ];

        XLSX.utils.book_append_sheet(wb, ws, "Очередь");

        // Скачивание
        const dateStr = new Date().toLocaleDateString('ru-RU').replace(/\./g, '-');
        XLSX.writeFile(wb, `Очередь_Бафов_${dateStr}.xlsx`);
        
        showToast("Excel-файл успешно скачан!");

    } catch (error) {
        console.error("Ошибка экспорта:", error);
        alert("Ошибка при создании Excel: " + error.message);
    }
}


function showFinishNotification(playerName, type, remDays) {
    // 1. Находим или создаем контейнер
    let container = document.querySelector('.finish-toast-container');
    if (!container) {
        container = document.createElement('div');
        container.className = 'finish-toast-container';
        document.body.appendChild(container);
    }

    // 2. Создаем уведомление
    const toast = document.createElement('div');
    toast.className = `finish-toast ${type === 'Стройка' ? 'stroyka' : 'issledovanie'}`;
    
    const typeText = type === 'Стройка' ? 'стройку' : 'исследование';
    toast.innerHTML = `Игрок <strong>${playerName}</strong> скоро закончит ${typeText} (осталось ${remDays} дн.)`;
    
    container.appendChild(toast);
    
    // Показываем с анимацией
    setTimeout(() => toast.classList.add('show'), 10);
    
    // Скрываем через 5 секунд и удаляем элемент
    setTimeout(() => {
        toast.classList.remove('show');
        setTimeout(() => {
            if (toast.parentNode) toast.parentNode.removeChild(toast);
            // Если в контейнере больше нет уведомлений, удаляем и его
            if (container.children.length === 0) {
                container.parentNode.removeChild(container);
            }
        }, 400);
    }, 5000);
}

window.copyNick = function(name) {
    if (!name) return;
    navigator.clipboard.writeText(name).then(() => {
        showToast(`Ник "${name}" скопирован!`);
    }).catch(() => {
        // Fallback для старых браузеров
        const textArea = document.createElement('textarea');
        textArea.value = name;
        document.body.appendChild(textArea);
        textArea.select();
        document.execCommand('copy');
        document.body.removeChild(textArea);
        showToast(`Ник "${name}" скопирован!`);
    });
};

window.clearAllianceSearch = function() {
    const input = document.getElementById('alliance-search');
    if (input) {
        input.value = '';
        localStorage.setItem('allianceSearch', '');
        filterAlliance();
    }
};

async function updateQueueStats() {
    try {
        const snapshot = await db.collection('queue').get();
        const data = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));

        data.forEach(row => {
            const card = document.querySelector(`.player-card[data-id="${row.id}"]`);
            if (!card) return;

            const startDate = new Date(`${row.start_date}T${row.start_time || '00:00:00'}`);
            const today = new Date();
            let diffMs = Math.max(0, today - startDate);
            let passedDays = diffMs / (1000 * 60 * 60 * 24);

            const b5 = row.buff_5 || 0, b10 = row.buff_10 || 0, b15 = row.buff_15 || 0;
            let rem = Math.max(0, row.total_days - passedDays);
            rem = rem * Math.pow(0.95, b5) * Math.pow(0.90, b10) * Math.pow(0.85, b15);
            rem = Math.round(rem * 100) / 100;

            const remTextEl = card.querySelector(`#rem-text-${row.id}`);
            const progressEl = card.querySelector(`#progress-${row.id}`);
            const statusEl = card.querySelector(`#status-${row.id}`);
            if (remTextEl) remTextEl.textContent = `${rem}/${row.total_days} дн.`;
            if (progressEl) progressEl.value = Math.max(0, Math.min(100, (rem / row.total_days) * 100));
            if (statusEl) {
                let statusText = "В работе", statusClass = "status-Вработе";
                if (rem < 10.99) { statusText = "Закончено"; statusClass = "status-Закончено"; }
                else if (b5 > 0 || b10 > 0 || b15 > 0) { statusText = "Ускорено"; statusClass = "status-Ускорено"; }
                statusEl.textContent = statusText;
                statusEl.className = `status-badge ${statusClass}`;
            }
        });
    } catch (error) {
        console.error("Ошибка updateQueueStats:", error);
    }
}

window.toggleSidebar = function() {
    const sidebar = document.getElementById('sidebar');
    sidebar.classList.toggle('open');
    if (sidebar.classList.contains('open')) {
        updateSidebar();
    }
};

async function updateSidebar() {
    try {
        const snapshot = await db.collection('queue').get();
        const data = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
        data.sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));

        const stroyka = data.filter(r => r.type === 'Стройка');
        const issled = data.filter(r => r.type === 'Исследование');

        const formatList = (rows) => rows.map((row, i) => {
            const startDate = new Date(`${row.start_date}T${row.start_time || '00:00:00'}`);
            const today = new Date();
            let diffMs = Math.max(0, today - startDate);
            let passedDays = diffMs / (1000 * 60 * 60 * 24);

            const b5 = row.buff_5 || 0, b10 = row.buff_10 || 0, b15 = row.buff_15 || 0;
            let remDays = Math.max(0, row.total_days - passedDays);
            remDays = remDays * Math.pow(0.95, b5) * Math.pow(0.90, b10) * Math.pow(0.85, b15);

            const fullDays = Math.floor(remDays);
            const remainingHours = Math.round((remDays - fullDays) * 24);
            let finalDays = fullDays, finalHours = remainingHours;
            if (finalHours === 24) { finalDays += 1; finalHours = 0; }

            let timeStr = '';
            if (finalDays > 0) timeStr += `${finalDays}дн. `;
            if (finalHours > 0 || finalDays === 0) timeStr += `${finalHours}ч.`;

            return `${i + 1}. ${row.player_name} — ${timeStr.trim()}`;
        }).join('\n');

        document.getElementById('sidebar-stroyka-list').textContent = stroyka.length ? formatList(stroyka) : 'Пусто';
        document.getElementById('sidebar-issled-list').textContent = issled.length ? formatList(issled) : 'Пусто';
    } catch (e) {
        console.error(e);
    }
}

let selectMode = false;
let selectedIds = new Set();

window.toggleSelectMode = function() {
    selectMode = !selectMode;
    selectedIds.clear();

    document.getElementById('btn-select-mode').style.display = selectMode ? 'none' : '';
    document.getElementById('btn-select-all').style.display = selectMode ? '' : 'none';
    document.getElementById('btn-buff-15').style.display = selectMode ? '' : 'none';
    document.getElementById('btn-buff-10').style.display = selectMode ? '' : 'none';
    document.getElementById('btn-buff-5').style.display = selectMode ? '' : 'none';
    document.getElementById('btn-delete-selected').style.display = selectMode ? '' : 'none';
    document.getElementById('btn-cancel-select').style.display = selectMode ? '' : 'none';

    // Точечно добавить/убрать чекбоксы в существующих карточках
    document.querySelectorAll('.player-card').forEach(card => {
        const h3 = card.querySelector('h3');
        if (!h3) return;
        const existing = h3.querySelector('.card-checkbox');
        const id = card.getAttribute('data-id');

        if (selectMode && !existing) {
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.className = 'card-checkbox';
            cb.checked = selectedIds.has(id);
            cb.onchange = (e) => toggleSelect(id, e.target.checked);
            h3.prepend(cb);
        } else if (!selectMode && existing) {
            existing.remove();
        }
    });

    updateSelectAllIcon();
};

window.toggleSelectAll = function() {
    const cards = document.querySelectorAll('.player-card');
    const total = cards.length;
    if (total === 0) return;

    if (selectedIds.size >= total) {
        // Снимаем всех
        selectedIds.clear();
        cards.forEach(card => {
            const cb = card.querySelector('.card-checkbox');
            if (cb) cb.checked = false;
        });
    } else {
        // Выбираем всех
        cards.forEach(card => {
            const id = card.getAttribute('data-id');
            if (id) {
                selectedIds.add((id));
                const cb = card.querySelector('.card-checkbox');
                if (cb) cb.checked = true;
            }
        });
    }
    updateSelectAllIcon();
};

window.updateSelectAllIcon = function() {
    const btn = document.getElementById('btn-select-all');
    if (!btn) return;
    const cards = document.querySelectorAll('.player-card');
    const total = cards.length;
    if (total === 0) { btn.textContent = '☐'; return; }
    btn.textContent = (selectedIds.size >= total) ? '☑' : '☐';
};

window.deleteSelected = async function() {
    if (selectedIds.size === 0) { alert("Выберите игроков!"); return; }
    openConfirmDeleteSelected();
};

window.confirmDeleteSelected = async function() {
    closeConfirmDeleteSelected();
    const idsToDelete = Array.from(selectedIds);
    if (idsToDelete.length === 0) return;

    // 1. Снимок для отмены — один раз на всё
    snapshotLocked = false;
    await saveSnapshot();
    snapshotLocked = true;

    // 2. Собираем имена ДО удаления (из DOM-карточек)
    const names = {};
    idsToDelete.forEach(id => {
        const card = document.querySelector(`.player-card[data-id="${id}"]`);
        if (!card) return;
        const h3 = card.querySelector('h3');
        if (!h3) return;
        const clone = h3.cloneNode(true);
        const cb = clone.querySelector('.card-checkbox');
        if (cb) cb.remove();
        const num = clone.querySelector('.queue-number');
        if (num) num.remove();
        names[id] = clone.textContent.trim() || 'Без имени';
    });

    try {
        // 3. Удаляем документы и пишем в историю имя
        for (let id of idsToDelete) {
            await db.collection('queue').doc(id).delete();
            await logHistory(`Удален(а) ${names[id] || 'выбранный игрок'}`);
        }
    } finally {
        snapshotLocked = false;
    }

    // 4. Удаляем DOM-карточки этих id
    idsToDelete.forEach(id => {
        const card = document.querySelector(`.player-card[data-id="${id}"]`);
        if (card) card.remove();
    });

    // 5. Пересчитываем номера в каждом списке (Стройка / Исследования)
    const lists = document.querySelectorAll('.queue-list');
    lists.forEach(list => {
        let n = 0;
        list.querySelectorAll('.player-card').forEach(c => {
            n++;
            const numEl = c.querySelector('.queue-number');
            if (numEl) numEl.textContent = n;
            c.setAttribute('data-num', n);
        });
        // Если карточек не осталось — показать заглушку
        if (n === 0) {
            const section = list.closest('#queue-stroyka, #queue-issledovanie');
            const isStroyka = section && section.id === 'queue-stroyka';
            if (!list.querySelector('.empty-text')) {
                const p = document.createElement('p');
                p.className = 'empty-text';
                p.textContent = isStroyka ? 'Нет активных строек.' : 'Нет активных исследований.';
                list.appendChild(p);
            }
        }
    });

    // 6. Сбрасываем режим выбора и возвращаем кнопки
    selectedIds.clear();
    selectMode = false;
    toggleSelectMode();

    // 7. Обновляем историю
    await loadHistory();
};

window.buffSelected = async function(percent) {
    if (selectedIds.size === 0) { alert("Выберите игроков!"); return; }

    const ids = Array.from(selectedIds);
    const colBuff = `buff_${percent}`;

    // 1. Снимок для отмены — один раз на всё
    snapshotLocked = false;
    await saveSnapshot();
    snapshotLocked = true;

    try {
        // 2. Читаем все выбранные строки параллельно
        const selectedRows = await Promise.all(
            ids.map(id => db.collection('queue').doc(id).get())
        );

        // Собираем данные (только существующие)
        const rows = selectedRows
            .filter(doc => doc.exists)
            .map(doc => ({ id: doc.id, ...doc.data() }));

        // 3. Для каждой строки — вычисляем новые значения
        //    (buff + sender, если sender задан; или из поля ввода)
        const updates = []; // { id, data }
        // const nowStr = ... // если нужно

        for (const row of rows) {
            const currentVal = row[colBuff] || 0;
            const newVal = currentVal + 1;

            const updated = { ...row, [colBuff]: newVal };

            // Отправитель: если в строке нет — берём из поля ввода
            let currentWho = row.sender_5 || row.sender_10 || row.sender_15 || "";
            if (!currentWho) {
                const input = document.getElementById(`sender-search-${row.id}`);
                if (input) currentWho = input.value.trim();
            }
            if (currentWho) {
                updated.sender_5 = currentWho;
                updated.sender_10 = currentWho;
                updated.sender_15 = currentWho;
            }

            updates.push({ id: row.id, data: updated, currentWho });
        }

        // 4. Обновляем каждую выбранную строку (только buff + sender) — параллельно
        await Promise.all(updates.map(u =>
            db.collection('queue').doc(u.id).update({
                [colBuff]: u.data[colBuff],
                ...(u.currentWho ? { sender_5: u.currentWho, sender_10: u.currentWho, sender_15: u.currentWho } : {})
            })
        ));

        // 5. Если нужно — обновить otherRows/senderRows (как в applyBuff)
        //    ... (можно опустить для массового, если не критично, или сделать аналогично)

        // 6. Логируем одно общее событие (или по каждому — на твой выбор)
        const namesList = updates.map(u => u.data.player_name).join(', ');
        await logHistory(`Массовый баф ${percent}% для ${updates.length} игроков: ${namesList}`);

        // 7. Точечно обновляем карточки (без перерисовки всей очереди)
        for (const u of updates) {
            await updateCardStats(u.id, u.data);
        }

        await loadHistory();
        showToast(`Баф ${percent}% выдан ${updates.length} игрокам`);
    } finally {
        snapshotLocked = false;
    }

    // selectedIds.clear();
    // selectMode = false;
    // toggleSelectMode();
};

window.toggleSelect = function(rowId, checked) {
    if (checked) selectedIds.add(rowId);
    else selectedIds.delete(rowId);
    updateSelectAllIcon();
};

// --- Глобальная навигация стрелками в списках «Кто скинул» ---
document.addEventListener('keydown', (e) => {
    if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) return;
    const input = document.activeElement;
    if (!input || !input.classList.contains('sender-input')) return;
    const idMatch = input.id.match(/sender-search-(.+)/);
    if (!idMatch) return;
    const dropdown = document.getElementById(`sender-dropdown-${idMatch[1]}`);
    if (!dropdown || !dropdown.classList.contains('active')) return;
    const items = dropdown.querySelectorAll('.dropdown-item');
    if (!items.length) return;

    let idx = Array.from(items).findIndex(el => el.classList.contains('highlighted'));
    if (e.key === 'ArrowDown') { idx = (idx + 1) % items.length; e.preventDefault(); }
    if (e.key === 'ArrowUp') { idx = (idx - 1 + items.length) % items.length; e.preventDefault(); }
    items.forEach((el, i) => el.classList.toggle('highlighted', i === idx));
    if (e.key === 'Enter') { e.preventDefault(); if (items[idx]) items[idx].click(); }
});

window.clearBuffs = async function(rowId, playerName) {
    try {
        await db.collection('queue').doc(rowId).update({
            buff_5: 0, buff_10: 0, buff_15: 0,
            sender_5: null, sender_10: null, sender_15: null
        });
        await logHistory(`Сброшены все бафы у ${playerName}`);
        await updateCardStats(rowId);
        await loadHistory();
    } catch (error) {
        alert("Ошибка: " + error.message);
    }
};

window.openConfirmDeleteSelected = function() {
    if (selectedIds.size === 0) {
        alert("Выберите игроков!");
        return;
    }
    document.getElementById('confirm-delete-selected-text').textContent =
        `Удалить ${selectedIds.size} записей?`;
    document.getElementById('confirm-delete-selected-modal').classList.add('active');
};

window.closeConfirmDeleteSelected = function() {
    document.getElementById('confirm-delete-selected-modal').classList.remove('active');
};

async function saveSnapshot() {
    if (snapshotLocked) return; // уже есть снимок для текущего массового действия
    try {
        const snapshot = await db.collection('queue').get();
        lastSnapshot = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
        const btn = document.getElementById('btn-undo');
        if (btn) btn.style.display = '';
    } catch (e) {
        console.error("Ошибка сохранения снимка:", e);
    }
}

window.undoLastAction = async function() {
    if (!lastSnapshot || lastSnapshot.length === 0) {
        showToast("Нечего отменять");
        return;
    }

    try {
        const current = await db.collection('queue').get();
        const batch = db.batch();

        current.docs.forEach(doc => batch.delete(doc.ref));

        lastSnapshot.forEach(item => {
            const { id, ...data } = item;
            batch.set(db.collection('queue').doc(id), data);
        });

        await batch.commit();

        lastSnapshot = null;
        const btn = document.getElementById('btn-undo');
        if (btn) btn.style.display = 'none';

        await loadQueue();
        await loadHistory();
        showToast("Действие отменено");
    } catch (e) {
        console.error("Ошибка отмены:", e);
        alert("Не удалось отменить: " + e.message);
    }
};

window.clearQueueSearch = function() {
    const input = document.getElementById('queue-search');
    if (input) {
        input.value = '';
        localStorage.setItem('queueSearch', '');
        filterQueueByNick('');
    }
};


init();

setInterval(() => {
    // Обновляем дату в поле (на случай смены дня)
    const dateInput = document.getElementById('add-date');
    if (dateInput) {
        const todayStr = getTodayStr();
        if (dateInput.value !== todayStr) {
            dateInput.value = todayStr;
            dateInput.max = todayStr;
        }
    }
    
    if (editingRowId === null) {
        updateQueueStats();
    }
}, 30000);

// Автообновление очереди (чтобы видеть изменения с других устройств)
setInterval(() => {
    if (document.hidden || editingRowId !== null) return;
    loadQueue();
}, 30000);
