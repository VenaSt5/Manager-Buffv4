// --- ВАЖНО: Убедитесь, что в index.html вы добавили скрипты Firebase и firebaseConfig ---
// Переменная db создается в index.html и доступна здесь глобально

let playersList = [];
let currentFilter = "Все";
let editingRowId = null;

async function init() {
    switchTab(localStorage.getItem('currentTab') || 'manager')
    const dateInput = document.getElementById('add-date');
    if (dateInput) {
        const todayStr = new Date().toISOString().split('T')[0];
        dateInput.value = todayStr;
        dateInput.max = todayStr;
    }
    toggleTimeInput();

    await refreshUI();
    
    document.getElementById('add-form').addEventListener('submit', addQueueItem);
    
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
    
    function renderDropdown(list) {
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
            loadQueue();
        });
    });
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
        start_date = now.toISOString().split('T')[0];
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
        

        await db.collection('queue').add({
            player_name: playerName,
            type: type,
            start_date: start_date,
            start_time: start_time,
            total_days: days,
            sort_order: nextOrder,
            buff_5: 0, buff_10: 0, buff_15: 0,
            sender_5: null, sender_10: null, sender_15: null
        });

        document.getElementById('add-form').reset();
        document.querySelector('input[name="time-mode"][value="now"]').checked = true;
        toggleTimeInput();
        document.getElementById('player-search').value = "";
        document.getElementById('selected-player-value').value = "";
        
        await logHistory(`Добавлен(а) ${playerName} (${type}) на ${days} дн.`);
        await refreshUI();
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
        
        initDragAndDrop();
    } catch (error) {
        console.error("Ошибка загрузки очереди:", error);
    }
}

function createCard(row, num) {
    const div = document.createElement('div');
    div.className = 'player-card';
    div.setAttribute('draggable', 'true');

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

    div.innerHTML = `
        <div class="player-header">
            <div class="player-info-group">
                <h3><span class="queue-number">${num}</span> ${row.player_name}</h3>
                <p>${row.start_date.split('-').reverse().join('.')} | <strong>${row.total_days} дн.</strong></p>
                <span class="status-badge ${statusClass}">${statusText}</span>
            </div>
            <div>
                <button class="action-btn" onclick="startEdit('${row.id}')" title="Редактировать">✏️</button>
                <button class="action-btn" onclick="deleteRow('${row.id}', '${row.player_name.replace(/'/g, "\\'")}')" title="Удалить">🗑️</button>
            </div>
        </div>
        
        <div class="progress-container">
            <span class="progress-text">${rem} дн.</span>
            <progress value="${progressVal}" max="100"></progress>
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
            <button onclick="applyBuff('${rowId}', '${percent}', 1)">${percent}% - ${count}</button>
            <button class="minus" onclick="applyBuff('${rowId}', '${percent}', -1)">-</button>
        </div>
    `;
}

// Применение бафа (Firebase версия)
async function applyBuff(rowId, percent, delta) {
    try {
        const docRef = db.collection('queue').doc(rowId);
        const doc = await docRef.get();
        if (!doc.exists) return;
        
        const row = doc.data();
        const colBuff = `buff_${percent}`;
        const currentVal = row[colBuff] || 0;
        if (delta < 0 && currentVal <= 0) return;

        const currentWho = row.sender_5 || row.sender_10 || row.sender_15 || "";

        await docRef.update({ [colBuff]: currentVal + delta });

        const otherSnapshot = await db.collection('queue')
            .where('player_name', '==', row.player_name)
            .where('type', '==', row.type)
            .get();
            
        const updates = [];
        otherSnapshot.forEach(oDoc => {
            if (oDoc.id !== rowId) {
                const oVal = oDoc.data()[colBuff] || 0;
                if (delta < 0 && oVal <= 0) return;
                updates.push(oDoc.ref.update({ [colBuff]: oVal + delta }));
            }
        });
        await Promise.all(updates);

        if (currentWho && currentWho !== row.player_name) {
            const senderSnapshot = await db.collection('queue')
                .where('player_name', '==', currentWho)
                .where('type', '==', row.type)
                .get();
            
            const senderUpdates = [];
            senderSnapshot.forEach(sDoc => {
                const sVal = sDoc.data()[colBuff] || 0;
                if (delta < 0 && sVal <= 0) return;
                senderUpdates.push(sDoc.ref.update({ [colBuff]: sVal + delta }));
            });
            await Promise.all(senderUpdates);
        }

        let logMsg = "";
        if (currentWho) {
            if (delta > 0) {
                logMsg = `${row.player_name} получил(а) ${percent}% от ${currentWho} (${row.type})`;
            } else {
                logMsg = `${row.player_name} потерял(а) ${percent}% от ${currentWho} (${row.type})`;
            }
        } else {
            if (delta > 0) {
                logMsg = `${row.player_name} получил(а) ${percent}% (${row.type})`;
            } else {
                logMsg = `${row.player_name} потерял(а) ${percent}% (${row.type})`;
            }
        }
        
        await logHistory(logMsg);
        await refreshUI();
    } catch (error) {
        console.error("Ошибка при применении бафа:", error);
    }
}

async function updateSender(rowId, newWho, b5, b10, b15) {
    const updateData = {};
    if (b5 > 0) updateData['sender_5'] = newWho || null;
    if (b10 > 0) updateData['sender_10'] = newWho || null;
    if (b15 > 0) updateData['sender_15'] = newWho || null;
    
    if (Object.keys(updateData).length > 0) {
        await db.collection('queue').doc(rowId).update(updateData);
        await loadQueue();
    }
}

async function clearSender(rowId) {
    await db.collection('queue').doc(rowId).update({ sender_5: null, sender_10: null, sender_15: null });
    await loadQueue();
}

window.startEdit = function(rowId) {
    editingRowId = rowId;
    loadQueue();
};

window.cancelEdit = function() {
    editingRowId = null;
    loadQueue();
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

    try {
        const docRef = db.collection('queue').doc(rowId);
        const doc = await docRef.get();
        const oldName = doc.exists ? doc.data().player_name : "Неизвестно";

        await docRef.update({
            player_name: newName,
            start_date: newDate,
            start_time: newTime,
            total_days: newDays
        });

        editingRowId = null;
        let logMsg = `Изменен(а) ${oldName}`;
        if (oldName !== newName) logMsg += ` -> ${newName}`;
        await logHistory(logMsg);
        await refreshUI();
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
    await db.collection('queue').doc(rowId).delete();
    await logHistory(`Удален(а) ${playerName}`);
    await refreshUI();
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
    const input = document.getElementById(`sender-search-${rowId}`);
    if (input.value) input.value = "";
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
    document.querySelectorAll('.tab-btn').forEach(btn => btn.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach(content => content.classList.remove('active'));
    
    const activeBtn = document.querySelector(`.tab-btn[onclick="switchTab('${tabId}')"]`);
    const activeContent = document.getElementById(`tab-${tabId}`);
    
    if (activeBtn) activeBtn.classList.add('active');
    if (activeContent) activeContent.classList.add('active');

    localStorage.setItem('currentTab', tabId);

    // 4. Запускаем загрузку данных для нужной вкладки
    if (tabId === 'stats') {
        loadStats();
    }
    if (tabId === 'manager') {
        // Если нужно, чтобы при возврате обновлялась очередь
        loadQueue(); 
    }
        if (tabId === 'alliance') {
        loadAlliance(); 
    }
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
                        <strong>${row.sort_order || '-'}. ${safeName}</strong>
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
                        <strong>${row.sort_order || '-'}. ${safeName}</strong>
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

// Включаем сохранение по Enter для модального окна союзников
document.addEventListener('DOMContentLoaded', () => {
    const modal = document.getElementById('alliance-modal');
    if (modal) {
        modal.addEventListener('keydown', (e) => {
            // Если нажали Enter и это не кнопка (чтобы не было двойного нажатия)
            if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') {
                e.preventDefault(); // Отменяем стандартное поведение
                saveAllianceMember(); // Вызываем функцию сохранения
            }
        });
    }
});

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
    
    // Если элементов нет, ничего не делаем
    if (!searchInput || !filterSelect) return;

    const searchText = searchInput.value.toLowerCase();
    const filterPos = filterSelect.value;
    const cards = document.querySelectorAll('.alliance-card');
    
    let visibleCount = 0;

    cards.forEach(card => {
        const nameElement = card.querySelector('.alliance-info strong');
        const cardName = nameElement ? nameElement.textContent.toLowerCase() : '';
        
        // Безопасно ищем позицию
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

init();

setInterval(() => {
    if (editingRowId === null) {
        loadQueue();
    }
}, 30000);