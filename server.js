const express = require('express');
const app = express();
const http = require('http').createServer(app);
const io = require('socket.io')(http, {
    cors: {
        origin: "*",
        methods: ["GET", "POST"]
    },
    // NETWORK OPTIMIZASYONLARI
    pingTimeout: 60000,
    pingInterval: 25000,
    transports: ['websocket', 'polling'], // WebSocket öncelikli
    upgradeTimeout: 10000,
    maxHttpBufferSize: 1e6, // 1MB max buffer
    perMessageDeflate: { // Compression
        threshold: 1024 // 1KB üzeri compress et
    }
});
const path = require('path');

const PORT = process.env.PORT || 3000;

// Static dosyalar
app.use(express.static(path.join(__dirname)));

// Ana sayfa
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

// API: Odalar listesi (Socket.IO olmadan da çalışsın)
app.get('/api/rooms', (req, res) => {
    res.json(getRoomsList());
});

// ===== OYUN ODALARI SİSTEMİ =====
let gameRooms = new Map();
let playerSockets = new Map(); // socketId -> player info

class GameRoom {
    constructor(id, name, hostName, isPrivate = false, password = null) {
        this.id = id;
        this.name = name;
        this.hostName = hostName;
        this.isPrivate = isPrivate;
        this.password = password;
        this.players = [];
        this.ball = { x: 0, y: 0.5, z: 0, vx: 0, vy: 0, vz: 0 };
        this.score = { blue: 0, red: 0 };
        this.gameStarted = false;
        this.createdAt = Date.now();
        this.lastActivity = Date.now();
    }

    addPlayer(socket, playerName) {
        if (this.isFull()) return null;
        
        const playerNumber = this.players.length + 1;
        const player = {
            id: socket.id,
            playerNumber: playerNumber,
            team: playerNumber === 1 ? 'blue' : 'red',
            x: 0,
            y: 0.5,
            z: playerNumber === 1 ? 8 : -8,
            name: playerName || `Kedi ${playerNumber}`,
            connected: true,
            lastPing: Date.now()
        };
        this.players.push(player);
        this.lastActivity = Date.now();
        
        return player;
    }

    removePlayer(socketId) {
        const player = this.players.find(p => p.id === socketId);
        if (player) {
            player.connected = false;
            player.disconnectedAt = Date.now();
        }
        
        // 30 saniye sonra hala bağlanmadıysa sil
        setTimeout(() => {
            this.players = this.players.filter(p => p.id !== socketId || p.connected);
            if (this.players.length === 0) {
                console.log(`🗑️ Oda boşaldı: ${this.id}`);
            }
        }, 30000);
        
        return this.players.length === 0;
    }

    isFull() {
        return this.players.filter(p => p.connected).length >= 2;
    }

    getInfo() {
        return {
            id: this.id,
            name: this.name,
            hostName: this.hostName,
            isPrivate: this.isPrivate,
            playerCount: this.players.filter(p => p.connected).length,
            maxPlayers: 2,
            isFull: this.isFull(),
            gameStarted: this.gameStarted,
            createdAt: this.createdAt
        };
    }
}

// ===== YARDIMCI FONKSİYONLAR =====
function getRoomsList() {
    const rooms = [];
    gameRooms.forEach((room) => {
        if (!room.isPrivate) {
            rooms.push(room.getInfo());
        }
    });
    return rooms.sort((a, b) => b.createdAt - a.createdAt);
}

// THROTTLE - Gereksiz broadcast'leri engelle
let broadcastTimer = null;
let pendingBroadcast = false;

function broadcastRoomsList(immediate = false) {
    // IMMEDIATE: Oda kapatma/host çıkışında HEMEN gönder
    if (immediate) {
        io.emit('roomsList', getRoomsList());
        pendingBroadcast = false;
        if (broadcastTimer) {
            clearTimeout(broadcastTimer);
            broadcastTimer = null;
        }
        return;
    }
    
    // Normal throttle
    pendingBroadcast = true;
    
    if (broadcastTimer) return; // Zaten bekliyor
    
    broadcastTimer = setTimeout(() => {
        if (pendingBroadcast) {
            io.emit('roomsList', getRoomsList());
            pendingBroadcast = false;
        }
        broadcastTimer = null;
    }, 100); // 100ms throttle
}

// Eski odaları ve boş odaları temizle
setInterval(() => {
    const now = Date.now();
    const thirtyMinutes = 30 * 60 * 1000;
    let cleanedCount = 0;
    
    gameRooms.forEach((room, roomId) => {
        const connectedPlayers = room.players.filter(p => p.connected).length;
        
        // 30 dakikadan eski VEYA tüm oyuncuları offline
        if (now - room.lastActivity > thirtyMinutes || connectedPlayers === 0) {
            console.log(`🗑️ Oda temizlendi: ${room.name} (${roomId}) - Boş: ${connectedPlayers === 0}`);
            gameRooms.delete(roomId);
            
            // Oyuncuları da sil
            room.players.forEach(p => playerSockets.delete(p.id));
            cleanedCount++;
        }
    });
    
    if (cleanedCount > 0) {
        console.log(`🧽 ${cleanedCount} oda temizlendi`);
        broadcastRoomsList(true); // IMMEDIATE
    }
}, 60000); // Her dakika kontrol et

// ===== SOCKET.IO BAĞLANTILARI =====
io.on('connection', (socket) => {
    console.log(`🐱 Yeni oyuncu bağlandı: ${socket.id}`);
    
    // Bağlanan oyuncuya odalar listesini gönder
    socket.emit('roomsList', getRoomsList());
    
    // Odalar listesi iste
    socket.on('getRooms', () => {
        socket.emit('roomsList', getRoomsList());
    });
    
    // Yeni oda oluştur
    socket.on('createRoom', (data) => {
        const { playerName, roomName, isPrivate, password } = data;
        const roomId = `room_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
        
        const room = new GameRoom(
            roomId,
            roomName || `${playerName}'in Odası`,
            playerName,
            isPrivate || false,
            password || null
        );
        
        gameRooms.set(roomId, room);
        socket.join(roomId);
        
        const player = room.addPlayer(socket, playerName);
        playerSockets.set(socket.id, { roomId, player });
        
        socket.emit('roomCreated', {
            room: room.getInfo(),
            player: player
        });
        
        broadcastRoomsList();
        console.log(`🏠 Yeni oda oluşturuldu: ${roomName} (${roomId})`);
    });
    
    // Odaya katıl
    socket.on('joinRoom', (data) => {
        const { roomId, playerName, password } = data;
        const room = gameRooms.get(roomId);
        
        if (!room) {
            socket.emit('error', { message: 'Oda bulunamadı!' });
            return;
        }
        
        if (room.isFull()) {
            socket.emit('error', { message: 'Oda dolu!' });
            return;
        }
        
        if (room.isPrivate && room.password !== password) {
            socket.emit('error', { message: 'Yanlış şifre!' });
            return;
        }
        
        socket.join(roomId);
        const player = room.addPlayer(socket, playerName);
        
        if (!player) {
            socket.emit('error', { message: 'Odaya katılınamadı!' });
            return;
        }
        
        playerSockets.set(socket.id, { roomId, player });
        
        // Odadaki diğer oyunculara bildir
        socket.to(roomId).emit('playerJoined', player);
        
        // Katılan oyuncuya bilgi gönder
        socket.emit('roomJoined', {
            room: room.getInfo(),
            player: player,
            players: room.players
        });
        
        // Odadaki TÜME oyunculara güncel oyuncu listesini gönder
        io.to(roomId).emit('playersUpdate', {
            players: room.players.filter(p => p.connected)
        });
        
        broadcastRoomsList();
    });
    
    // Oyunu başlat (sadece host)
    socket.on('startGame', (data) => {
        const playerInfo = playerSockets.get(socket.id);
        if (!playerInfo) return;
        
        const { roomId } = playerInfo;
        const room = gameRooms.get(roomId);
        
        if (!room) return;
        
        // Sadece ilk oyuncu (host) başlatabilir
        if (room.players[0]?.id !== socket.id) {
            socket.emit('error', { message: 'Sadece host oyunu başlatabilir!' });
            return;
        }
        
        if (room.players.filter(p => p.connected).length < 2) {
            socket.emit('error', { message: 'En az 2 oyuncu gerekli!' });
            return;
        }
        
        room.gameStarted = true;
        io.to(roomId).emit('gameStart', {
            roomId: room.id,
            players: room.players,
            ball: room.ball
        });
        console.log(`🎮 Oyun başladı! Oda: ${room.name} (Host: ${room.hostName})`);
        
        broadcastRoomsList();
    });
    
    // Odayı kapat (sadece host)
    socket.on('closeRoom', () => {
        const playerInfo = playerSockets.get(socket.id);
        if (!playerInfo) return;
        
        const { roomId } = playerInfo;
        const room = gameRooms.get(roomId);
        
        if (!room) return;
        
        // Sadece host kapatabilir
        if (room.players[0]?.id !== socket.id) {
            socket.emit('error', { message: 'Sadece host odayı kapatabilir!' });
            return;
        }
        
        // Odadaki herkese bildir
        io.to(roomId).emit('roomClosed', { message: 'Host odayı kapattı!' });
        
        // Odayı sil
        gameRooms.delete(roomId);
        
        // Oyuncuları temizle
        room.players.forEach(player => {
            playerSockets.delete(player.id);
        });
        
        console.log(`🗑️ Oda kapatıldı: ${room.name} (${roomId})`);
        broadcastRoomsList(true); // IMMEDIATE - Throttle bypass
    });

    // Heartbeat / Ping
    socket.on('ping', () => {
        const playerInfo = playerSockets.get(socket.id);
        if (playerInfo && playerInfo.player) {
            playerInfo.player.lastPing = Date.now();
        }
        socket.emit('pong');
    });
    
    // Oyuncu hareketi (THROTTLED)
    const playerMoveThrottle = new Map();
    
    socket.on('playerMove', (data) => {
        const playerInfo = playerSockets.get(socket.id);
        if (!playerInfo) return;
        
        // THROTTLE: Her 33ms'de bir gönder (30 FPS)
        const now = Date.now();
        const lastSent = playerMoveThrottle.get(socket.id) || 0;
        if (now - lastSent < 33) return;
        playerMoveThrottle.set(socket.id, now);
        
        const { roomId } = playerInfo;
        const room = gameRooms.get(roomId);
        
        if (room) {
            const player = room.players.find(p => p.id === socket.id);
            if (player) {
                player.x = data.x;
                player.y = data.y;
                player.z = data.z;
                room.lastActivity = Date.now();
                
                // Diğer oyuncuya pozisyonu gönder (COMPRESSED)
                socket.to(roomId).emit('opponentMove', {
                    playerId: socket.id,
                    x: data.x,
                    y: data.y,
                    z: data.z
                });
            }
        }
    });

    // Top hareketi (host oyuncu kontrol eder) - THROTTLED
    const ballUpdateThrottle = new Map();
    
    socket.on('ballUpdate', (data) => {
        const playerInfo = playerSockets.get(socket.id);
        if (!playerInfo) return;
        
        // THROTTLE: Her 16ms'de bir (60 FPS) - Guest için smooth
        const now = Date.now();
        const lastSent = ballUpdateThrottle.get(socket.id) || 0;
        if (now - lastSent < 16) return;
        ballUpdateThrottle.set(socket.id, now);
        
        const { roomId } = playerInfo;
        const room = gameRooms.get(roomId);
        
        if (room && room.players[0]?.id === socket.id) { // Sadece host
            room.ball = data;
            room.lastActivity = Date.now();
            socket.to(roomId).emit('ballSync', data);
        }
    });

    // Gol atıldı
    socket.on('goal', (data) => {
        const playerInfo = playerSockets.get(socket.id);
        if (!playerInfo) return;
        
        const { roomId } = playerInfo;
        const room = gameRooms.get(roomId);
        
        if (room) {
            if (data.team === 'blue') room.score.blue++;
            else room.score.red++;
            room.lastActivity = Date.now();

            io.to(roomId).emit('scoreUpdate', room.score);
            console.log(`⚽ GOL! ${data.team} takımı - Skor: ${room.score.blue}-${room.score.red}`);
        }
    });
    
    // Player vuruş sinyali (feedback için)
    socket.on('playerHit', (data) => {
        const playerInfo = playerSockets.get(socket.id);
        if (!playerInfo) return;
        
        const { roomId } = playerInfo;
        const room = gameRooms.get(roomId);
        
        if (room) {
            room.lastActivity = Date.now();
            // Diğer oyuncuya bildir (visual feedback için)
            socket.to(roomId).emit('playerHit', data);
        }
    });
    
    // Reconnect
    socket.on('reconnect', (data) => {
        const { roomId, playerName } = data;
        const room = gameRooms.get(roomId);
        
        if (room) {
            const player = room.players.find(p => p.name === playerName);
            if (player && !player.connected) {
                player.id = socket.id;
                player.connected = true;
                socket.join(roomId);
                playerSockets.set(socket.id, { roomId, player });
                
                socket.emit('reconnected', { player, room: room.getInfo() });
                socket.to(roomId).emit('opponentReconnected', player);
                console.log(`🔄 ${playerName} yeniden bağlandı!`);
            }
        }
    });

    // Bağlantı koptu
    socket.on('disconnect', () => {
        console.log(`👋 Oyuncu ayrıldı: ${socket.id}`);
        
        const playerInfo = playerSockets.get(socket.id);
        if (playerInfo) {
            const { roomId } = playerInfo;
            const room = gameRooms.get(roomId);
            
            if (room) {
                // HOST çıkıyorsa odayı HEMEN kapat
                if (room.players[0]?.id === socket.id) {
                    console.log(`👑 HOST ayrıldı, oda kapatılıyor: ${room.name}`);
                    
                    // Diğer oyunculara bildir
                    socket.to(roomId).emit('roomClosed', { 
                        message: 'Host odadan ayrıldı, oda kapatıldı!' 
                    });
                    
                    // Odayı hemen sil
                    gameRooms.delete(roomId);
                    
                    // Tüm oyuncuları temizle
                    room.players.forEach(player => {
                        playerSockets.delete(player.id);
                    });
                    
                    // Listeyi HEMEN güncelle
                    broadcastRoomsList(true); // IMMEDIATE - Host çıktı
                } else {
                    // Guest çıkıyorsa normal işlem
                    const isEmpty = room.removePlayer(socket.id);
                    
                    if (isEmpty) {
                        // Oda boş, 30 saniye sonra silinecek
                        console.log(`⏳ Oda boşaldı, 30 saniye bekleniyor: ${roomId}`);
                        setTimeout(() => {
                            if (gameRooms.has(roomId)) {
                                const currentRoom = gameRooms.get(roomId);
                                if (currentRoom.players.filter(p => p.connected).length === 0) {
                                    gameRooms.delete(roomId);
                                    broadcastRoomsList(true); // IMMEDIATE
                                    console.log(`🗑️ Oda otomatik silindi: ${roomId}`);
                                }
                            }
                        }, 30000);
                    } else {
                        // Diğer oyuncuya bildir
                        socket.to(roomId).emit('opponentDisconnected', {
                            message: 'Rakibiniz bağlantıyı kaybetti. 30 saniye bekleniyor...'
                        });
                    }
                    
                    broadcastRoomsList();
                }
            }
            
            playerSockets.delete(socket.id);
        }
    });
});

// Server başlat
http.listen(PORT, () => {
    console.log(`\n🚀 Kedi Futbol Server Başladı!`);
    console.log(`📡 http://localhost:${PORT}`);
    console.log(`⚽ Oyuncular bekleniyor...\n`);
});
