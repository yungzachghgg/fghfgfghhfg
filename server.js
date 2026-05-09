const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

// ometv backend - deployed on railway
// TODO: move this to env vars later lol
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'ometv-secret-key-change-this-in-prod';

const app = express();
const server = http.createServer(app);

// enable cors for frontend
app.use(cors({
  origin: '*', // fix this later, too lazy rn
  methods: ['GET', 'POST', 'PUT', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));

app.use(express.json());

// store users in memory for now (will switch to postgres later maybe)
let users = [];
let onlineCount = 0;

// waiting queue for random matching
let waitingQueue = [];
let activeRooms = new Map(); // roomId -> {user1, user2}

// --- middleware ---
function authMiddleware(req, res, next) {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'no token provided' });
  
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    next();
  } catch (err) {
    return res.status(403).json({ error: 'invalid token' });
  }
}

// --- routes ---

// health check for railway
app.get('/api/health', (req, res) => {
  res.json({ 
    status: 'ok', 
    onlineUsers: onlineCount,
    uptime: process.uptime()
  });
});

// get online count
app.get('/api/online', (req, res) => {
  res.json({ count: onlineCount + Math.floor(Math.random() * 500) + 1000 });
});

// signup
app.post('/api/auth/signup', async (req, res) => {
  try {
    const { email, password, fullname, gender } = req.body;
    
    if (!email || !password || !fullname) {
      return res.status(400).json({ error: 'missing required fields' });
    }
    
    // check if user exists
    const existing = users.find(u => u.email === email);
    if (existing) {
      return res.status(409).json({ error: 'email already registered' });
    }
    
    // hash password
    const hashedPassword = await bcrypt.hash(password, 10);
    
    const newUser = {
      id: Date.now().toString(),
      email,
      password: hashedPassword,
      fullname,
      gender: gender || 'other',
      createdAt: new Date().toISOString(),
      isPremium: false,
      country: req.headers['cf-ipcountry'] || 'unknown'
    };
    
    users.push(newUser);
    
    const token = jwt.sign(
      { userId: newUser.id, email: newUser.email, fullname: newUser.fullname },
      JWT_SECRET,
      { expiresIn: '7d' }
    );
    
    res.status(201).json({
      token,
      user: {
        id: newUser.id,
        email: newUser.email,
        fullname: newUser.fullname,
        gender: newUser.gender
      }
    });
  } catch (err) {
    console.error('signup error:', err);
    res.status(500).json({ error: 'server error' });
  }
});

// login
app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    
    const user = users.find(u => u.email === email);
    if (!user) {
      return res.status(401).json({ error: 'invalid credentials' });
    }
    
    const valid = await bcrypt.compare(password, user.password);
    if (!valid) {
      return res.status(401).json({ error: 'invalid credentials' });
    }
    
    const token = jwt.sign(
      { userId: user.id, email: user.email, fullname: user.fullname },
      JWT_SECRET,
      { expiresIn: '7d' }
    );
    
    res.json({
      token,
      user: {
        id: user.id,
        email: user.email,
        fullname: user.fullname,
        gender: user.gender
      }
    });
  } catch (err) {
    console.error('login error:', err);
    res.status(500).json({ error: 'server error' });
  }
});

// get current user
app.get('/api/auth/me', authMiddleware, (req, res) => {
  const user = users.find(u => u.id === req.user.userId);
  if (!user) return res.status(404).json({ error: 'user not found' });
  
  res.json({
    id: user.id,
    email: user.email,
    fullname: user.fullname,
    gender: user.gender,
    isPremium: user.isPremium
  });
});

// report user
app.post('/api/report', authMiddleware, (req, res) => {
  const { reason, details, roomId } = req.body;
  console.log(`[REPORT] from ${req.user.fullname}: ${reason} in room ${roomId}`);
  // TODO: actually store reports in db and review them
  res.json({ success: true, message: 'report submitted' });
});

// --- socket.io signaling for WebRTC ---

const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

io.on('connection', (socket) => {
  onlineCount++;
  io.emit('online_count', onlineCount);
  
  console.log(`[+] client connected: ${socket.id} | online: ${onlineCount}`);
  
  // join waiting queue for random matching
  socket.on('join_queue', (data) => {
    const { gender, country, preferences } = data || {};
    
    socket.userData = {
      gender: gender || 'other',
      country: country || 'unknown',
      preferences: preferences || {}
    };
    
    // try to find match
    let match = null;
    for (let i = 0; i < waitingQueue.length; i++) {
      const candidate = waitingQueue[i];
      // basic matching - can add gender/country filters later
      if (candidate.id !== socket.id) {
        match = candidate;
        waitingQueue.splice(i, 1);
        break;
      }
    }
    
    if (match) {
      // create room
      const roomId = `room_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
      
      socket.join(roomId);
      match.join(roomId);
      
      socket.partnerId = match.id;
      match.partnerId = socket.id;
      socket.currentRoom = roomId;
      match.currentRoom = roomId;
      
      activeRooms.set(roomId, {
        user1: socket.id,
        user2: match.id,
        startedAt: Date.now()
      });
      
      // notify both
      socket.emit('matched', { roomId, peerId: match.id });
      match.emit('matched', { roomId, peerId: socket.id });
      
      console.log(`[MATCH] ${socket.id} <-> ${match.id} in ${roomId}`);
    } else {
      // no match, add to queue
      waitingQueue.push(socket);
      socket.emit('searching');
      console.log(`[QUEUE] ${socket.id} added to queue (${waitingQueue.length})`);
    }
  });
  
  // WebRTC signaling
  socket.on('offer', (data) => {
    const { roomId, offer } = data;
    socket.to(roomId).emit('offer', { offer, senderId: socket.id });
  });
  
  socket.on('answer', (data) => {
    const { roomId, answer } = data;
    socket.to(roomId).emit('answer', { answer, senderId: socket.id });
  });
  
  socket.on('ice_candidate', (data) => {
    const { roomId, candidate } = data;
    socket.to(roomId).emit('ice_candidate', { candidate, senderId: socket.id });
  });
  
  // chat messages
  socket.on('chat_message', (data) => {
    const { roomId, message } = data;
    socket.to(roomId).emit('chat_message', {
      message,
      senderId: socket.id,
      timestamp: Date.now()
    });
  });
  
  // typing indicator
  socket.on('typing', (data) => {
    const { roomId } = data;
    socket.to(roomId).emit('typing', { senderId: socket.id });
  });
  
  // skip / next person
  socket.on('skip', () => {
    leaveCurrentRoom(socket);
    socket.emit('searching');
    // re-add to queue after brief delay
    setTimeout(() => {
      socket.emit('join_queue', socket.userData);
    }, 500);
  });
  
  // disconnect cleanup
  socket.on('disconnect', () => {
    onlineCount--;
    io.emit('online_count', onlineCount);
    
    // remove from queue if waiting
    waitingQueue = waitingQueue.filter(s => s.id !== socket.id);
    
    // cleanup room
    leaveCurrentRoom(socket);
    
    console.log(`[-] client disconnected: ${socket.id} | online: ${onlineCount}`);
  });
});

function leaveCurrentRoom(socket) {
  if (socket.currentRoom) {
    const room = activeRooms.get(socket.currentRoom);
    if (room) {
      // notify partner
      const partnerId = room.user1 === socket.id ? room.user2 : room.user1;
      const partner = io.sockets.sockets.get(partnerId);
      if (partner) {
        partner.emit('peer_disconnected');
        partner.partnerId = null;
        partner.currentRoom = null;
      }
      activeRooms.delete(socket.currentRoom);
    }
    socket.leave(socket.currentRoom);
    socket.currentRoom = null;
    socket.partnerId = null;
  }
}

// start server
server.listen(PORT, () => {
  console.log(`
   ____  __  ___________   ____  ________
  / __ \/ / / / ____/   | / / / / /_  __/
 / / / / / / / __/ / /| |/ / / / / / /   
/ /_/ / /_/ / /___/ ___ / /_/ / / / /    
/_____/\____/_____/_/  |_\____/ /_/ /     
                                          
  Server running on port ${PORT}
  Railway deployment ready
  `);
});
