import * as THREE from 'three';

// ===== OYUN MODLARİ =====
const GameMode = {
    MENU: 'menu',
    LOCAL: 'local',
    ONLINE: 'online'
};

// ===== OYUN DEĞİŞKENLERİ =====
let scene, camera, renderer;
let field, ball, player1, player2;
let goalPost1, goalPost2;
let player1Velocity = new THREE.Vector3();
let player2Velocity = new THREE.Vector3();
let ballVelocity = new THREE.Vector3();
let score = { blue: 0, red: 0 };
let gameMode = GameMode.MENU;
let isGameRunning = false;
let isPaused = false;
let gameStartTime = 0;
let socket = null;
let myPlayer = null;
let isHost = false;

// Kontroller
const keys = {};
const PLAYER_SPEED = 0.2;
const PLAYER_SPRINT_SPEED = 0.35;
const BALL_FRICTION = 0.98;
const PLAYER_SIZE = 1;
const BALL_SIZE = 0.5;
const MAX_SCORE = 3;
let goalScored = false; // Gol tekrar sayılmasın

// Network interpolation için target pozisyonlar (GUEST için smooth movement)
let opponentTargetPos = { x: 0, y: 0, z: 0 };
let ballTargetPos = { x: 0, y: 0, z: 0 };
let ballTargetVel = { x: 0, y: 0, z: 0 };

// Sahada sınırlar
const FIELD_WIDTH = 20;
const FIELD_LENGTH = 30;

// Parçacık efektleri
let particles = [];

// ===== NETWORK OPTIMIZASYONLARI =====
// Throttle fonksiyonu
function throttle(func, limit) {
    let inThrottle;
    return function(...args) {
        if (!inThrottle) {
            func.apply(this, args);
            inThrottle = true;
            setTimeout(() => inThrottle = false, limit);
        }
    };
}

// Throttled emit fonksiyonları
const throttledPlayerMove = throttle((data) => {
    if (socket && socket.connected) {
        socket.emit('playerMove', data);
    }
}, 33); // 33ms = 30 FPS - Daha hızlı

const throttledBallUpdate = throttle((data) => {
    if (socket && socket.connected) {
        socket.emit('ballUpdate', data);
    }
}, 16); // 16ms = 60 FPS - Guest için smooth

// ===== MENÜ SİSTEMİ =====
let currentRoomId = null;
let playerName = '';
let roomsList = [];

// Odalar listesini çek (Socket.IO olmadan da çalışsın)
function fetchRoomsList() {
    fetch('/api/rooms')
        .then(res => res.json())
        .then(rooms => {
            renderRoomsList(rooms);
        })
        .catch(err => {
            console.warn('⚠️ Odalar listesi çekilemedi:', err);
        });
}

function initMenuSystem() {
    // Sayfa yüklendiğinde odaları çek (sidebar için)
    fetchRoomsList();
    
    // Her 5 saniyede bir otomatik güncelle
    setInterval(() => {
        if (gameMode === GameMode.MENU && !currentRoomId) {
            fetchRoomsList();
        }
    }, 5000);
    
    // Oda oluştur buton
    document.getElementById('create-room-btn').addEventListener('click', () => {
        playerName = document.getElementById('player-name').value.trim();
        if (!playerName || playerName.length < 2) {
            alert('Lütfen geçerli bir isim girin! (En az 2 karakter)');
            return;
        }
        if (playerName.length > 20) {
            alert('İsim çok uzun! (Maksimum 20 karakter)');
            return;
        }
        document.getElementById('create-room-modal').style.display = 'flex';
    });

    // Oda oluşturma modalını kapat
    document.getElementById('close-create-room').addEventListener('click', () => {
        document.getElementById('create-room-modal').style.display = 'none';
    });

    // Özel oda checkbox
    document.getElementById('private-room-checkbox').addEventListener('change', (e) => {
        document.getElementById('room-password-input').style.display = 
            e.target.checked ? 'block' : 'none';
    });

    // Oda oluştur onayla
    document.getElementById('confirm-create-room').addEventListener('click', () => {
        createRoom();
    });

    // Ana menüye dön
    document.getElementById('back-to-menu').addEventListener('click', () => {
        showMenu();
    });
    
    // Odayı kapat (sadece host)
    document.getElementById('close-room-btn').addEventListener('click', () => {
        if (socket && isHost) {
            if (confirm('Odayı kapatmak istediğinize emin misiniz?')) {
                socket.emit('closeRoom');
            }
        }
    });

    // Lokal oyna
    document.getElementById('play-local').addEventListener('click', () => {
        startLocalGame();
    });

    // Kontroller modal
    document.getElementById('show-controls').addEventListener('click', () => {
        document.getElementById('controls-modal').style.display = 'flex';
    });

    document.querySelectorAll('.close-modal').forEach(btn => {
        btn.addEventListener('click', () => {
            document.getElementById('controls-modal').style.display = 'none';
        });
    });

    // Lobby'den ayrıl
    document.getElementById('leave-lobby-btn').addEventListener('click', () => {
        if (socket) {
            socket.disconnect();
            socket = null;
        }
        showMenu();
    });
    
    // Oyunu başlat (sadece host)
    document.getElementById('start-game-btn').addEventListener('click', () => {
        if (!socket || !socket.connected) {
            alert('❌ Bağlantı yok! Lütfen bekleyin.');
            return;
        }
        
        if (!isHost) {
            alert('❌ Sadece HOST oyunu başlatabilir!');
            console.warn('⚠️ Guest oyun başlatmaya çalıştı - engellendi!');
            return;
        }
        
        console.log('🎮 HOST oyunu başlatıyor...');
        socket.emit('startGame');
    });

    // Pause menü
    document.getElementById('pause-btn').addEventListener('click', () => togglePause());
    document.getElementById('resume-btn').addEventListener('click', () => togglePause());
    document.getElementById('quit-btn').addEventListener('click', () => quitGame());

    // ESC ile pause
    window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && isGameRunning) togglePause();
    });
}

function showMenu() {
    document.getElementById('main-menu').style.display = 'flex';
    document.getElementById('lobby-screen').style.display = 'none';
    document.getElementById('game-hud').style.display = 'none';
    document.getElementById('pause-menu').style.display = 'none';
    document.getElementById('rooms-list-screen').style.display = 'none';
    document.getElementById('create-room-modal').style.display = 'none';
    gameMode = GameMode.MENU;
    isGameRunning = false;
    currentRoomId = null;
    myPlayer = null;
    isHost = false;
    
    // Butonları gizle
    document.getElementById('start-game-btn').style.display = 'none';
    document.getElementById('close-room-btn').style.display = 'none';
    
    if (socket) {
        socket.disconnect();
        socket = null;
    }
    
    // Ana menüye dönünce odaları yenile
    fetchRoomsList();
}

function hideMenu() {
    document.getElementById('main-menu').style.display = 'none';
    document.getElementById('controls-modal').style.display = 'none';
    document.getElementById('rooms-list-screen').style.display = 'none';
}

function showLobby(roomData) {
    hideMenu();
    document.getElementById('lobby-screen').style.display = 'flex';
    document.getElementById('lobby-room-name').textContent = `🏠 ${roomData.name}`;
}

function showGameHUD() {
    document.getElementById('game-hud').style.display = 'block';
}

function showRoomsList() {
    hideMenu();
    document.getElementById('rooms-list-screen').style.display = 'flex';
}

// ===== ODA SİSTEMİ =====
function createRoom() {
    const roomName = document.getElementById('room-name-input').value.trim() || `${playerName}'in Odası`;
    const isPrivate = document.getElementById('private-room-checkbox').checked;
    const password = isPrivate ? document.getElementById('room-password-input').value.trim() : null;
    
    document.getElementById('create-room-modal').style.display = 'none';
    
    initSocket();
    
    socket.emit('createRoom', {
        playerName: playerName,
        roomName: roomName,
        isPrivate: isPrivate,
        password: password
    });
}

function renderRoomsList(rooms) {
    roomsList = rooms;
    
    // Ana menü stats
    document.getElementById('active-rooms').textContent = rooms.length;
    
    let onlineCount = 0;
    rooms.forEach(room => onlineCount += room.playerCount);
    document.getElementById('online-players').textContent = onlineCount;
    
    // Sidebar güncellemesi
    const sidebarContainer = document.getElementById('sidebar-rooms-list');
    
    // Kendi odanı filtrele (HOST kendi odasını görmesin!)
    const filteredRooms = rooms.filter(room => room.id !== currentRoomId);
    
    document.getElementById('sidebar-room-count').textContent = filteredRooms.length;
    
    if (filteredRooms.length === 0) {
        sidebarContainer.innerHTML = `
            <div class="empty-rooms-sidebar">
                <p>😿 ${currentRoomId ? 'Başka oda yok' : 'Henüz oda yok'}</p>
                <p style="font-size: 12px; color: #999;">${currentRoomId ? 'Tek odasin!' : 'Oda oluştur!'}</p>
            </div>
        `;
        return;
    }
    
    sidebarContainer.innerHTML = filteredRooms.map(room => `
        <div class="sidebar-room-card ${room.isFull ? 'full' : ''}">
            <div class="sidebar-room-header">
                <div class="sidebar-room-name">${room.isPrivate ? '🔒 ' : ''}${room.name}</div>
                <div class="sidebar-room-status ${room.isFull ? 'full' : 'available'}">
                    ${room.isFull ? 'DOLU' : 'AÇ'}
                </div>
            </div>
            <div class="sidebar-room-info">
                <span class="sidebar-room-host">👑 ${room.hostName}</span>
                <span class="sidebar-room-players">${room.playerCount}/${room.maxPlayers}</span>
            </div>
            <button class="sidebar-join-btn ${room.isFull ? 'disabled' : ''}" 
                    onclick="joinRoomFromSidebar('${room.id}', ${room.isPrivate})" 
                    ${room.isFull ? 'disabled' : ''}>
                ${room.isFull ? '❌ DOLU' : '➡️ GİR'}
            </button>
        </div>
    `).join('');
}

function joinRoomFromSidebar(roomId, isPrivate) {
    // Zaten bir odadaysa giremez!
    if (currentRoomId) {
        alert('❌ Zaten bir odadasın! Önce odadan çık.');
        return;
    }
    
    playerName = document.getElementById('player-name').value.trim();
    if (!playerName || playerName.length < 2) {
        alert('Lütfen geçerli bir isim girin! (En az 2 karakter)');
        return;
    }
    if (playerName.length > 20) {
        alert('İsim çok uzun! (Maksimum 20 karakter)');
        return;
    }
    
    const room = roomsList.find(r => r.id === roomId);
    if (!room) {
        alert('❌ Oda bulunamadı!');
        return;
    }
    if (room.isFull) {
        alert('❌ Bu oda dolu!');
        return;
    }
    
    let password = null;
    if (isPrivate) {
        password = prompt('Oda şifresi:');
        if (!password) return;
    }
    
    initSocket();
    
    socket.emit('joinRoom', {
        roomId: roomId,
        playerName: playerName,
        password: password
    });
}

// Global scope'a ekle (HTML'den erişilebilir olsun)
window.joinRoomFromSidebar = joinRoomFromSidebar;

function joinRoom(roomId, isPrivate) {
    const room = roomsList.find(r => r.id === roomId);
    if (!room || room.isFull) return;
    
    let password = null;
    if (isPrivate) {
        password = prompt('Oda şifresi:');
        if (!password) return;
    }
    
    initSocket();
    
    socket.emit('joinRoom', {
        roomId: roomId,
        playerName: playerName,
        password: password
    });
}

function togglePause() {
    isPaused = !isPaused;
    document.getElementById('pause-menu').style.display = isPaused ? 'flex' : 'none';
}

function quitGame() {
    if (socket) socket.disconnect();
    score = { blue: 0, red: 0 };
    resetBall();
    if (player1) player1.position.set(0, PLAYER_SIZE / 2, 8);
    if (player2) player2.position.set(0, PLAYER_SIZE / 2, -8);
    showMenu();
}

// ===== SOCKET BAĞLANTISI =====
let pingInterval = null;
let reconnectAttempts = 0;
const MAX_RECONNECT_ATTEMPTS = 5;

function initSocket() {
    // Eski socket'i temizle
    if (socket) {
        if (socket.connected) {
            console.log('⚠️ Zaten bağlı, yeni bağlantı açmıyorum');
            return;
        }
        console.log('🔄 Eski socket temizleniyor...');
        socket.removeAllListeners();
        socket.disconnect();
        socket = null;
    }
    
    console.log('🔌 Yeni socket bağlantısı oluşturuluyor...');
    updateConnectionStatus('reconnecting');
    
    // Socket.IO'yu window'dan al (module scope için)
    const io = window.io;
    if (!io) {
        console.error('❌ Socket.IO yüklenmedi! Server çalışıyor mu?');
        alert('Socket.IO bağlantısı kurulamadı. Server çalışıyor mu?');
        return;
    }
    
    socket = io({
        reconnection: true,
        reconnectionAttempts: MAX_RECONNECT_ATTEMPTS,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 5000,
        timeout: 20000,
        forceNew: false,
        transports: ['websocket', 'polling']
    });

    // ===== BAĞLANTI YÖNETİMİ =====
    socket.on('connect', () => {
        console.log('✅ Server\'a bağlandı');
        updateConnectionStatus('connected');
        reconnectAttempts = 0;
        
        // Heartbeat başlat
        if (pingInterval) clearInterval(pingInterval);
        pingInterval = setInterval(() => {
            if (socket && socket.connected) {
                socket.emit('ping');
            }
        }, 5000);
        
        // Eğer oyun sırasında bağlantı kopmuşsa reconnect
        if (currentRoomId && myPlayer) {
            socket.emit('reconnect', {
                roomId: currentRoomId,
                playerName: myPlayer.name
            });
        }
    });

    socket.on('disconnect', (reason) => {
        console.log('❌ Bağlantı kesildi:', reason);
        updateConnectionStatus('disconnected');
        
        if (pingInterval) {
            clearInterval(pingInterval);
            pingInterval = null;
        }
        
        if (isGameRunning) {
            isPaused = true;
            alert('Bağlantı kesildi! Yeniden bağlanılıyor...');
        }
    });

    socket.on('connect_error', (error) => {
        console.error('❌ Bağlantı hatası:', error);
        reconnectAttempts++;
        updateConnectionStatus('reconnecting');
        
        if (reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
            alert('Sunucuya bağlanılamıyor! Lütfen daha sonra tekrar deneyin.');
            showMenu();
        }
    });

    socket.on('pong', () => {
        // Heartbeat alındı
    });

    // ===== ODA EVENT'LERİ =====
    socket.on('roomsList', (rooms) => {
        renderRoomsList(rooms);
    });

    socket.on('roomCreated', (data) => {
        console.log('🏠 Oda oluşturuldu:', data.room);
        currentRoomId = data.room.id;
        myPlayer = data.player;
        isHost = true;
        
        showLobby(data.room);
        updateLobbyPlayers([data.player]);
        addChatMessage('system', 'Oda oluşturuldu! Oyuncu bekleniyor...');
        
        // Host'a başlat ve kapat butonlarını göster
        const startBtn = document.getElementById('start-game-btn');
        const closeBtn = document.getElementById('close-room-btn');
        
        if (startBtn) startBtn.style.display = 'block';
        if (closeBtn) closeBtn.style.display = 'block';
        
        console.log('👑 HOST olarak oda oluşturuldu');
    });

    socket.on('roomJoined', (data) => {
        console.log('✅ Odaya katıldı:', data.room);
        currentRoomId = data.room.id;
        myPlayer = data.player;
        isHost = false;
        
        showLobby(data.room);
        updateLobbyPlayers(data.players);
        addChatMessage('system', `${data.room.name} odasına katıldın!`);
    });
    
    // Oyuncular güncellemesi
    socket.on('playersUpdate', (data) => {
        updateLobbyPlayers(data.players);
    });
    
    // Oyuncu katıldı bildirimi
    socket.on('playerJoined', (player) => {
        addChatMessage('system', `${player.name} odaya katıldı!`);
    });

    socket.on('gameStart', (data) => {
        console.log('🎮 Oyun başlıyor!', data);
        console.log('👤 Ben:', myPlayer);
        console.log('🎭 isHost:', isHost);
        
        document.getElementById('lobby-screen').style.display = 'none';
        showGameHUD();
        isGameRunning = true;
        isPaused = false;
        gameMode = GameMode.ONLINE;
        gameStartTime = Date.now();
        
        // Karakterleri doğru pozisyonlara koy
        if (player1 && player2) {
            player1.position.set(0, PLAYER_SIZE / 2, 8);   // Blue team
            player2.position.set(0, PLAYER_SIZE / 2, -8);  // Red team
        }
        
        // Topu ortaya koy
        if (ball) {
            ball.position.set(0, BALL_SIZE, 0);
            ballVelocity.set(0, 0, 0);
        }

        if (myPlayer) {
            console.log(`🎮 Ben ${myPlayer.playerNumber === 1 ? 'Player 1 (Mavi)' : 'Player 2 (Kırmızı)'} olarak oynuyorum`);
            
            document.getElementById('your-team').textContent = 
                `Sen: ${myPlayer.team === 'blue' ? '🔵 Mavi' : '🔴 Kırmızı'} Kedi (${myPlayer.name})`;
            
            if (data.players[0]) document.getElementById('blue-name').textContent = data.players[0].name;
            if (data.players[1]) document.getElementById('red-name').textContent = data.players[1].name;
        }
    });

    socket.on('opponentMove', (data) => {
        if (!myPlayer) return;
        // Hedef pozisyonu güncelle (interpolate edilecek)
        opponentTargetPos = { x: data.x, y: data.y, z: data.z };
    });

    socket.on('ballSync', (data) => {
        if (!isHost && ball) {
            // SADECE hedef set et - uygulama updateBallPhysics'te!
            ballTargetPos = { x: data.x, y: data.y, z: data.z };
            ballTargetVel = { x: data.vx, y: data.vy, z: data.vz };
        }
    });
    
    // Guest vuruş sinyali (sadece feedback için)
    socket.on('playerHit', (data) => {
        // Diğer oyuncu vurduğunda sound/effect eklenebilir
        console.log(`💥 Player ${data.playerNumber} vurdu!`);
    });

    socket.on('scoreUpdate', (newScore) => {
        score = newScore;
        updateScoreDisplay();
    });

    socket.on('opponentDisconnected', (data) => {
        alert(data.message);
        isPaused = true;
    });

    socket.on('opponentReconnected', (player) => {
        alert(`${player.name} yeniden bağlandı! Oyun devam ediyor.`);
        isPaused = false;
    });

    socket.on('reconnected', (data) => {
        console.log('🔄 Yeniden bağlandı!');
        myPlayer = data.player;
        currentRoomId = data.room.id;
        isPaused = false;
    });

    socket.on('roomClosed', (data) => {
        alert(data.message);
        showMenu();
    });
    
    socket.on('error', (data) => {
        alert('Hata: ' + data.message);
        showMenu();
    });
}

function updateConnectionStatus(status) {
    const statusEl = document.getElementById('connection-status');
    statusEl.className = 'connection-status ' + status;
    
    switch(status) {
        case 'connected':
            statusEl.textContent = '✅ Bağlı';
            break;
        case 'disconnected':
            statusEl.textContent = '❌ Bağlantı Koptu';
            break;
        case 'reconnecting':
            statusEl.textContent = '🔄 Yeniden Bağlanıyor...';
            break;
    }
}

// ===== LOBBY YÖNETİMİ =====
function updateLobbyPlayers(players) {
    const container = document.getElementById('lobby-players-list');
    const playerCount = document.getElementById('lobby-player-count');
    const statusEl = document.getElementById('lobby-status');
    const startBtn = document.getElementById('start-game-btn');
    
    playerCount.textContent = players.length;
    
    // Durum güncelle
    if (players.length >= 2) {
        statusEl.textContent = '✅ Hazır';
        statusEl.className = 'lobby-status ready';
        // SADECE HOST görür başlat butonunu
        if (isHost) {
            startBtn.style.display = 'block';
            console.log('👑 HOST: Başlat butonu aktif');
        } else {
            startBtn.style.display = 'none';
            console.log('👥 GUEST: Başlat butonu gizli');
        }
    } else {
        statusEl.textContent = '⏳ Bekliyor';
        statusEl.className = 'lobby-status';
        startBtn.style.display = 'none';
    }
    
    container.innerHTML = players.map((player, index) => `
        <div class="player-item ${index === 0 ? 'host' : ''}">
            <div class="player-name">
                ${index === 0 ? '👑 ' : ''}${player.name}
                ${player.id === (myPlayer?.id) ? ' (Sen)' : ''}
            </div>
            <div>
                ${index === 0 ? '<span class="player-badge host-badge">HOST</span>' : ''}
                <span class="player-badge team-${player.team}">${player.team === 'blue' ? 'MAVİ' : 'KIRMIZI'}</span>
            </div>
        </div>
    `).join('');
    
    // Boş slot göster
    if (players.length < 2) {
        container.innerHTML += `
            <div class="player-item" style="opacity: 0.5; border: 2px dashed #ccc;">
                <div class="player-name" style="color: #999;">
                    🔍 Oyuncu bekleniyor...
                </div>
            </div>
        `;
    }
}

function addChatMessage(type, message, playerName = null) {
    const chat = document.getElementById('lobby-chat');
    const msgDiv = document.createElement('div');
    msgDiv.className = `chat-message ${type}`;
    
    if (type === 'system') {
        msgDiv.textContent = `ℹ️ ${message}`;
    } else if (type === 'player') {
        msgDiv.innerHTML = `<span class="player-name">${playerName}:</span> ${message}`;
    }
    
    chat.appendChild(msgDiv);
    chat.scrollTop = chat.scrollHeight;
}

// ===== LOKAL OYUN =====
function startLocalGame() {
    hideMenu();
    showGameHUD();
    gameMode = GameMode.LOCAL;
    isGameRunning = true;
    gameStartTime = Date.now();
    score = { blue: 0, red: 0 };

    document.getElementById('your-team').textContent = '2 Oyuncu Modu';
    document.getElementById('blue-name').textContent = 'Mavi';
    document.getElementById('red-name').textContent = 'Kırmızı';
    
    updateScoreDisplay();
    resetBall();
    player1.position.set(0, PLAYER_SIZE / 2, 8);
    player2.position.set(0, PLAYER_SIZE / 2, -8);
}

// Init
function init() {
    // Menü sistemini başlat
    initMenuSystem();
    // Scene oluştur
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x87CEEB);
    scene.fog = new THREE.Fog(0x87CEEB, 50, 100);

    // Camera
    camera = new THREE.PerspectiveCamera(
        75,
        window.innerWidth / window.innerHeight,
        0.1,
        1000
    );
    camera.position.set(0, 25, 25);
    camera.lookAt(0, 0, 0);

    // Renderer
    renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    document.body.appendChild(renderer.domElement);

    // Işıklar
    const ambientLight = new THREE.AmbientLight(0xffffff, 0.6);
    scene.add(ambientLight);

    const directionalLight = new THREE.DirectionalLight(0xffffff, 0.8);
    directionalLight.position.set(10, 20, 10);
    directionalLight.castShadow = true;
    directionalLight.shadow.mapSize.width = 2048;
    directionalLight.shadow.mapSize.height = 2048;
    directionalLight.shadow.camera.near = 0.5;
    directionalLight.shadow.camera.far = 500;
    directionalLight.shadow.camera.left = -30;
    directionalLight.shadow.camera.right = 30;
    directionalLight.shadow.camera.top = 30;
    directionalLight.shadow.camera.bottom = -30;
    scene.add(directionalLight);

    // Futbol Sahası
    createField();
    
    // Kaleler
    createGoals();

    // Oyuncular (Kediler)
    createPlayers();

    // Top
    createBall();

    // Event Listeners
    window.addEventListener('keydown', (e) => keys[e.key.toLowerCase()] = true);
    window.addEventListener('keyup', (e) => keys[e.key.toLowerCase()] = false);
    window.addEventListener('resize', onWindowResize);

    // Animasyon döngüsünü başlat
    animate();
}

function createField() {
    // Zemin
    const groundGeometry = new THREE.PlaneGeometry(FIELD_WIDTH, FIELD_LENGTH);
    const groundMaterial = new THREE.MeshStandardMaterial({
        color: 0x2ecc71,
        roughness: 0.8
    });
    field = new THREE.Mesh(groundGeometry, groundMaterial);
    field.rotation.x = -Math.PI / 2;
    field.receiveShadow = true;
    scene.add(field);

    // Çizgiler
    const lineMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff });
    
    // Orta çizgi
    const middleLine = new THREE.Mesh(
        new THREE.PlaneGeometry(FIELD_WIDTH, 0.3),
        lineMaterial
    );
    middleLine.rotation.x = -Math.PI / 2;
    middleLine.position.y = 0.01;
    scene.add(middleLine);

    // Orta daire
    const circleGeometry = new THREE.RingGeometry(4.9, 5, 32);
    const circle = new THREE.Mesh(circleGeometry, lineMaterial);
    circle.rotation.x = -Math.PI / 2;
    circle.position.y = 0.01;
    scene.add(circle);

    // Kenar çizgileri
    const borderGeometry = new THREE.BoxGeometry(FIELD_WIDTH + 0.5, 0.5, 0.5);
    const borderMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff });
    
    const border1 = new THREE.Mesh(borderGeometry, borderMaterial);
    border1.position.set(0, 0.25, FIELD_LENGTH / 2);
    scene.add(border1);
    
    const border2 = new THREE.Mesh(borderGeometry, borderMaterial);
    border2.position.set(0, 0.25, -FIELD_LENGTH / 2);
    scene.add(border2);
    
    const sideBorderGeometry = new THREE.BoxGeometry(0.5, 0.5, FIELD_LENGTH);
    const border3 = new THREE.Mesh(sideBorderGeometry, borderMaterial);
    border3.position.set(FIELD_WIDTH / 2, 0.25, 0);
    scene.add(border3);
    
    const border4 = new THREE.Mesh(sideBorderGeometry, borderMaterial);
    border4.position.set(-FIELD_WIDTH / 2, 0.25, 0);
    scene.add(border4);
}

function createGoals() {
    const goalMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff });
    const postGeometry = new THREE.BoxGeometry(0.3, 2, 0.3);
    const barGeometry = new THREE.BoxGeometry(6, 0.3, 0.3);
    
    // Kale 1 (Mavi takım savunur)
    goalPost1 = new THREE.Group();
    const post1Left = new THREE.Mesh(postGeometry, goalMaterial);
    post1Left.position.set(-3, 1, FIELD_LENGTH / 2 + 0.5);
    const post1Right = new THREE.Mesh(postGeometry, goalMaterial);
    post1Right.position.set(3, 1, FIELD_LENGTH / 2 + 0.5);
    const post1Bar = new THREE.Mesh(barGeometry, goalMaterial);
    post1Bar.position.set(0, 2, FIELD_LENGTH / 2 + 0.5);
    goalPost1.add(post1Left, post1Right, post1Bar);
    scene.add(goalPost1);

    // Kale 2 (Kırmızı takım savunur)
    goalPost2 = new THREE.Group();
    const post2Left = new THREE.Mesh(postGeometry, goalMaterial);
    post2Left.position.set(-3, 1, -FIELD_LENGTH / 2 - 0.5);
    const post2Right = new THREE.Mesh(postGeometry, goalMaterial);
    post2Right.position.set(3, 1, -FIELD_LENGTH / 2 - 0.5);
    const post2Bar = new THREE.Mesh(barGeometry, goalMaterial);
    post2Bar.position.set(0, 2, -FIELD_LENGTH / 2 - 0.5);
    goalPost2.add(post2Left, post2Right, post2Bar);
    scene.add(goalPost2);
}

function createPlayers() {
    // Player 1 (Mavi KUTU)
    player1 = new THREE.Group();
    
    // Basit KUTU
    const boxGeometry = new THREE.BoxGeometry(PLAYER_SIZE, PLAYER_SIZE, PLAYER_SIZE);
    const box1Material = new THREE.MeshStandardMaterial({
        color: 0x3498db, // Mavi
        roughness: 0.5,
        metalness: 0.3
    });
    const box1 = new THREE.Mesh(boxGeometry, box1Material);
    box1.castShadow = true;
    player1.add(box1);
    
    // Kutu üstünde ok işareti (yön gösterici)
    const arrowGeometry = new THREE.ConeGeometry(0.2, 0.4, 4);
    const arrowMaterial = new THREE.MeshStandardMaterial({
        color: 0x2980b9
    });
    const arrow1 = new THREE.Mesh(arrowGeometry, arrowMaterial);
    arrow1.position.y = PLAYER_SIZE * 0.7;
    arrow1.rotation.x = Math.PI;
    player1.add(arrow1);

    player1.position.set(0, PLAYER_SIZE / 2, 8);
    scene.add(player1);

    // Player 2 (Kırmızı KUTU)
    player2 = new THREE.Group();
    
    // Basit KUTU
    const box2Material = new THREE.MeshStandardMaterial({
        color: 0xe74c3c, // Kırmızı
        roughness: 0.5,
        metalness: 0.3
    });
    const box2 = new THREE.Mesh(boxGeometry, box2Material);
    box2.castShadow = true;
    player2.add(box2);
    
    // Kutu üstünde ok işareti (yön gösterici)
    const arrow2Material = new THREE.MeshStandardMaterial({
        color: 0xc0392b
    });
    const arrow2 = new THREE.Mesh(arrowGeometry, arrow2Material);
    arrow2.position.y = PLAYER_SIZE * 0.7;
    arrow2.rotation.x = Math.PI;
    player2.add(arrow2);

    player2.position.set(0, PLAYER_SIZE / 2, -8);
    scene.add(player2);
}

function createBall() {
    const ballGeometry = new THREE.SphereGeometry(BALL_SIZE, 32, 32);
    const ballMaterial = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.3,
        metalness: 0.1
    });
    ball = new THREE.Mesh(ballGeometry, ballMaterial);
    ball.position.set(0, BALL_SIZE, 0);
    ball.castShadow = true;
    scene.add(ball);

    // Top deseni
    const patternGeometry = new THREE.SphereGeometry(BALL_SIZE + 0.01, 32, 32);
    const patternMaterial = new THREE.MeshBasicMaterial({
        color: 0x000000,
        wireframe: true
    });
    const pattern = new THREE.Mesh(patternGeometry, patternMaterial);
    ball.add(pattern);
}

function updatePlayerMovement() {
    if (!isGameRunning || isPaused) return;

    // Player 1 (WASD) - Lokal modda veya online'da kendi oyuncunsa
    if (gameMode === GameMode.LOCAL || (gameMode === GameMode.ONLINE && myPlayer?.playerNumber === 1)) {
        player1Velocity.set(0, 0, 0);
        const speed = keys['shift'] ? PLAYER_SPRINT_SPEED : PLAYER_SPEED;
        
        if (keys['w']) player1Velocity.z -= speed;
        if (keys['s']) player1Velocity.z += speed;
        if (keys['a']) player1Velocity.x -= speed;
        if (keys['d']) player1Velocity.x += speed;

        if (player1Velocity.length() > 0) {
            player1.position.add(player1Velocity);
            
            // KUTU animasyonu - hafif sallanma
            player1.rotation.y = Math.sin(Date.now() * 0.01) * 0.1;
            
            // Online modda pozisyonu gönder (THROTTLED)
            if (gameMode === GameMode.ONLINE) {
                throttledPlayerMove({
                    x: player1.position.x,
                    y: player1.position.y,
                    z: player1.position.z
                });
            }
        } else {
            player1.rotation.z *= 0.9; // Durunca yavaşça normal konuma dön
        }
        constrainPosition(player1);
    }

    // Player 2 (Arrow keys) - Lokal modda veya online'da kendi oyuncunsa
    if (gameMode === GameMode.LOCAL || (gameMode === GameMode.ONLINE && myPlayer?.playerNumber === 2)) {
        player2Velocity.set(0, 0, 0);
        const speed = keys['shift'] ? PLAYER_SPRINT_SPEED : PLAYER_SPEED;
        
        if (keys['arrowup']) player2Velocity.z -= speed;
        if (keys['arrowdown']) player2Velocity.z += speed;
        if (keys['arrowleft']) player2Velocity.x -= speed;
        if (keys['arrowright']) player2Velocity.x += speed;

        if (player2Velocity.length() > 0) {
            player2.position.add(player2Velocity);
            
            // KUTU animasyonu - hafif sallanma
            player2.rotation.y = Math.sin(Date.now() * 0.01) * 0.1;
            
            // Online modda pozisyonu gönder (THROTTLED)
            if (gameMode === GameMode.ONLINE) {
                throttledPlayerMove({
                    x: player2.position.x,
                    y: player2.position.y,
                    z: player2.position.z
                });
            }
        } else {
            player2.rotation.z *= 0.9;
        }
        constrainPosition(player2);
    }
    
    // Online modda OPPONENT için SMOOTH INTERPOLATION
    if (gameMode === GameMode.ONLINE && myPlayer) {
        const opponent = myPlayer.playerNumber === 1 ? player2 : player1;
        
        if (opponent && opponentTargetPos) {
            // Lerp ile yumuşak geçiş (0.5 = daha responsive!)
            opponent.position.x += (opponentTargetPos.x - opponent.position.x) * 0.5;
            opponent.position.y += (opponentTargetPos.y - opponent.position.y) * 0.5;
            opponent.position.z += (opponentTargetPos.z - opponent.position.z) * 0.5;
            
            // Opponent animasyonu
            if (Math.abs(opponentTargetPos.x - opponent.position.x) > 0.01 || 
                Math.abs(opponentTargetPos.z - opponent.position.z) > 0.01) {
                opponent.rotation.y = Math.sin(Date.now() * 0.01) * 0.1;
            }
        }
    }
}

function constrainPosition(object) {
    const margin = PLAYER_SIZE / 2;
    object.position.x = Math.max(-FIELD_WIDTH / 2 + margin, Math.min(FIELD_WIDTH / 2 - margin, object.position.x));
    object.position.z = Math.max(-FIELD_LENGTH / 2 + margin, Math.min(FIELD_LENGTH / 2 - margin, object.position.z));
}

function updateBallPhysics() {
    if (!isGameRunning || isPaused) return;
    
    // FİZİK HESAPLAMA: Sadece lokal veya host
    if (gameMode === GameMode.LOCAL || (gameMode === GameMode.ONLINE && isHost)) {
        // Top fizik
        ball.position.add(ballVelocity);
        ballVelocity.multiplyScalar(BALL_FRICTION);

        // Topun yerle teması
        if (ball.position.y <= BALL_SIZE) {
            ball.position.y = BALL_SIZE;
        } else {
            // Basit yerçekimi
            ballVelocity.y -= 0.01;
        }

        // Duvar çarpması (YAN DUVARLAR - X ekseni)
        if (Math.abs(ball.position.x) >= FIELD_WIDTH / 2 - BALL_SIZE) {
            ballVelocity.x *= -0.8;
            ball.position.x = Math.sign(ball.position.x) * (FIELD_WIDTH / 2 - BALL_SIZE);
            createParticles(ball.position, 5, 0xffffff);
        }
        
        // Duvar çarpması (KALE ARKASI DUVARLAR - Z ekseni)
        // Gol değilse duvara çarpmalı
        const goalWidth = 6;
        const isInGoalWidth = Math.abs(ball.position.x) < goalWidth / 2;
        
        // ÜST DUVAR (Kırmızı kale arkası) - Gol genişliği dışında
        if (ball.position.z >= FIELD_LENGTH / 2 - BALL_SIZE && !isInGoalWidth) {
            ballVelocity.z *= -0.8;
            ball.position.z = FIELD_LENGTH / 2 - BALL_SIZE;
            createParticles(ball.position, 5, 0xffffff);
        }
        
        // ALT DUVAR (Mavi kale arkası) - Gol genişliği dışında
        if (ball.position.z <= -FIELD_LENGTH / 2 + BALL_SIZE && !isInGoalWidth) {
            ballVelocity.z *= -0.8;
            ball.position.z = -FIELD_LENGTH / 2 + BALL_SIZE;
            createParticles(ball.position, 5, 0xffffff);
        }

        // Oyuncu-top çarpışması (HER İKİ OYUNCU)
        checkPlayerBallCollision(player1);
        checkPlayerBallCollision(player2);

        // Gol kontrolü
        checkGoal();

        // Online modda topu senkronize et (THROTTLED)
        if (gameMode === GameMode.ONLINE && isHost) {
            throttledBallUpdate({
                x: ball.position.x,
                y: ball.position.y,
                z: ball.position.z,
                vx: ballVelocity.x,
                vy: ballVelocity.y,
                vz: ballVelocity.z
            });
        }
    }
    
    // 🔥 GUEST: Ball physics TAMAMEN KAPALI!
    // Sadece server'dan gelen pozisyonu uygula
    if (gameMode === GameMode.ONLINE && !isHost) {
        // Smooth interpolation - server'dan gelen pozisyona git (0.6 = hızlı ama smooth!)
        if (ballTargetPos) {
            ball.position.lerp(new THREE.Vector3(ballTargetPos.x, ballTargetPos.y, ballTargetPos.z), 0.6);
        }
        if (ballTargetVel) {
            ballVelocity.lerp(new THREE.Vector3(ballTargetVel.x, ballTargetVel.y, ballTargetVel.z), 0.6);
        }
        
        // Sadece visual feedback için collision check (ball'ı hareket ettirmeden!)
        if (myPlayer) {
            const myPlayerObject = myPlayer.playerNumber === 1 ? player1 : player2;
            if (myPlayerObject) {
                checkPlayerBallCollisionVisual(myPlayerObject);
            }
        }
    }

    // Top rotasyonu (herkes için)
    ball.rotation.x += ballVelocity.z * 0.1;
    ball.rotation.z -= ballVelocity.x * 0.1;
    
    // Parçacıkları güncelle
    updateParticles();
}

function checkPlayerBallCollision(player) {
    const distance = player.position.distanceTo(ball.position);
    const minDistance = PLAYER_SIZE / 2 + BALL_SIZE;

    if (distance < minDistance) {
        // Çarpışma vektörü
        const direction = new THREE.Vector3()
            .subVectors(ball.position, player.position)
            .normalize();

        // Oyuncu hızına göre güç
        const playerVel = player === player1 ? player1Velocity : player2Velocity;
        const force = 0.3 + playerVel.length() * 0.5;
        
        ballVelocity.add(direction.multiplyScalar(force));
        
        // Topa yukarı doğru hafif kaldırma
        ballVelocity.y = 0.15;

        // Topun oyuncunun içine girmesini engelle
        ball.position.copy(player.position).add(direction.multiplyScalar(minDistance));
        
        // Parçacık efekti
        createParticles(ball.position, 8, player === player1 ? 0x3498db : 0xe74c3c);
    }
}

// 🔥 GUEST için SADECE VISUAL collision (top hareket ETMİYOR!)
function checkPlayerBallCollisionVisual(player) {
    const distance = player.position.distanceTo(ball.position);
    const minDistance = PLAYER_SIZE / 2 + BALL_SIZE;

    if (distance < minDistance) {
        // Sadece visual feedback - parçacık efekti
        createParticles(ball.position, 8, player === player1 ? 0x3498db : 0xe74c3c);
        
        // Host'a sadece "vurdum" sinyali gönder (pozisyon değil!)
        if (socket && socket.connected) {
            socket.emit('playerHit', {
                playerNumber: player === player1 ? 1 : 2,
                timestamp: Date.now()
            });
        }
    }
}

function checkGoal() {
    if (goalScored) return; // Gol zaten atıldı, tekrar kontrol etme
    
    const goalWidth = 6;
    const isInGoalWidth = Math.abs(ball.position.x) < goalWidth / 2;

    // Gol 1 (Kırmızı takım kazanır)
    if (ball.position.z > FIELD_LENGTH / 2 && isInGoalWidth) {
        goalScored = true; // Gol bayrağı
        score.red++;
        console.log('🔴 KIRMIZI GOL!', score);
        showGoalAnimation('red');
        
        // Online modda skoru gönder
        if (gameMode === GameMode.ONLINE && socket && isHost) {
            socket.emit('goal', { team: 'red' });
        }
        
        updateScoreDisplay();
        
        setTimeout(() => {
            checkWinner();
            resetBall();
        }, 2000);
    }

    // Gol 2 (Mavi takım kazanır)
    if (ball.position.z < -FIELD_LENGTH / 2 && isInGoalWidth) {
        goalScored = true; // Gol bayrağı
        score.blue++;
        console.log('🔵 MAVİ GOL!', score);
        showGoalAnimation('blue');
        
        // Online modda skoru gönder
        if (gameMode === GameMode.ONLINE && socket && isHost) {
            socket.emit('goal', { team: 'blue' });
        }
        
        updateScoreDisplay();
        
        setTimeout(() => {
            checkWinner();
            resetBall();
        }, 2000);
    }

    // Top sınırları
    if (Math.abs(ball.position.z) >= FIELD_LENGTH / 2 + 2) {
        resetBall();
    }
}

function resetBall() {
    ball.position.set(0, BALL_SIZE, 0);
    ballVelocity.set(0, 0, 0);
    goalScored = false; // Gol bayrağını sıfırla
    console.log('⚽ Top sıfırlandı');
}

function updateScoreDisplay() {
    document.getElementById('blue-score').textContent = score.blue;
    document.getElementById('red-score').textContent = score.red;
}

// ===== PARÇACIK SİSTEMİ =====
function createParticles(position, count, color) {
    for (let i = 0; i < count; i++) {
        const geometry = new THREE.SphereGeometry(0.05, 8, 8);
        const material = new THREE.MeshBasicMaterial({ color: color });
        const particle = new THREE.Mesh(geometry, material);
        
        particle.position.copy(position);
        particle.userData.velocity = new THREE.Vector3(
            (Math.random() - 0.5) * 0.3,
            Math.random() * 0.3,
            (Math.random() - 0.5) * 0.3
        );
        particle.userData.lifetime = 1.0;
        
        scene.add(particle);
        particles.push(particle);
    }
}

function updateParticles() {
    for (let i = particles.length - 1; i >= 0; i--) {
        const particle = particles[i];
        
        particle.position.add(particle.userData.velocity);
        particle.userData.velocity.y -= 0.01; // Yerçekimi
        particle.userData.lifetime -= 0.02;
        
        particle.material.opacity = particle.userData.lifetime;
        particle.material.transparent = true;
        
        if (particle.userData.lifetime <= 0) {
            scene.remove(particle);
            particle.geometry.dispose();
            particle.material.dispose();
            particles.splice(i, 1);
        }
    }
}

// ===== GOL ANIMASYONU =====
function showGoalAnimation(team) {
    const goalDiv = document.getElementById('goal-animation');
    const goalTeamText = goalDiv.querySelector('.goal-team');
    
    goalTeamText.textContent = team === 'blue' ? '🔵 MAVİ TAKIM GOL ATTI!' : '🔴 KIRMIZI TAKIM GOL ATTI!';
    goalTeamText.style.color = team === 'blue' ? '#3498db' : '#e74c3c';
    
    goalDiv.style.display = 'flex';
    
    // Konfeti efekti
    createParticles(new THREE.Vector3(0, 3, 0), 50, team === 'blue' ? 0x3498db : 0xe74c3c);
    
    setTimeout(() => {
        goalDiv.style.display = 'none';
    }, 2000);
}

// ===== KAZANAN KONTROLÜ =====
function checkWinner() {
    console.log('🏆 Kazanan kontrolü:', score, 'MAX_SCORE:', MAX_SCORE);
    
    if (score.blue >= MAX_SCORE) {
        console.log('🔵 MAVİ KAZANDI!');
        setTimeout(() => {
            alert(`🎉 MAVİ TAKIM KAZANDI! 🎉\n\nSkor: ${score.blue} - ${score.red}`);
            quitGame();
        }, 500);
        return;
    }
    
    if (score.red >= MAX_SCORE) {
        console.log('🔴 KIRMIZI KAZANDI!');
        setTimeout(() => {
            alert(`🎉 KIRMIZI TAKIM KAZANDI! 🎉\n\nSkor: ${score.blue} - ${score.red}`);
            quitGame();
        }, 500);
        return;
    }
}

// ===== ZAMANLAYICI =====
function updateTimer() {
    if (!isGameRunning || isPaused) return;
    
    const elapsed = Math.floor((Date.now() - gameStartTime) / 1000);
    const minutes = Math.floor(elapsed / 60);
    const seconds = elapsed % 60;
    
    const timerEl = document.getElementById('timer');
    if (timerEl) {
        timerEl.textContent = `${minutes}:${seconds.toString().padStart(2, '0')}`;
    }
}

function onWindowResize() {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
}

function animate() {
    requestAnimationFrame(animate);

    if (!isPaused) {
        updatePlayerMovement();
        updateBallPhysics();
        updateTimer();
    }

    renderer.render(scene, camera);
}

// Sayfa yüklendiğinde sadece UI'ı hazırla
window.addEventListener('DOMContentLoaded', () => {
    console.log('🎮 Kedi Futbol yüklendi!');
    // Socket başlatma - Sadece gerektiğinde başlatılacak
    // (Oda oluştur veya oda listesini görüntüle butonlarına basınca)
});

// Oyunu başlat
init();
