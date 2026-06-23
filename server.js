const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const nodemailer = require('nodemailer');
const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const fs = require('fs');
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY || 'sk_test_your_stripe_secret_key');
const twilio = require('twilio');
const Razorpay = require('razorpay');

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(cors());
app.use(bodyParser.json({ limit: '10mb' }));
app.use(bodyParser.urlencoded({ extended: true, limit: '10mb' }));
app.use(express.static('.'));
app.use('/uploads', express.static('uploads'));

// JWT Secret
const JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key-change-in-production';

// File upload configuration
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    const uploadDir = 'uploads/';
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });
    }
    cb(null, uploadDir);
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    cb(null, file.fieldname + '-' + uniqueSuffix + path.extname(file.originalname));
  }
});

const upload = multer({ 
  storage: storage,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB limit
  fileFilter: function (req, file, cb) {
    const allowedTypes = /jpeg|jpg|png|gif|pdf|doc|docx/;
    const extname = allowedTypes.test(path.extname(file.originalname).toLowerCase());
    const mimetype = allowedTypes.test(file.mimetype);
    
    if (mimetype && extname) {
      return cb(null, true);
    } else {
      cb(new Error('Only images and documents are allowed'));
    }
  }
});

// Authentication middleware
const authenticateToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ success: false, message: 'Access token required' });
  }

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) {
      return res.status(403).json({ success: false, message: 'Invalid token' });
    }
    req.user = user;
    next();
  });
};

// Database setup
const db = new sqlite3.Database('./bookings.db');

// Initialize database tables
db.serialize(() => {
  // Existing tables
  db.run(`CREATE TABLE IF NOT EXISTS bookings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT,
    preferred_date TEXT NOT NULL,
    session_type TEXT,
    message TEXT,
    status TEXT DEFAULT 'pending',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS demos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    clinic_name TEXT NOT NULL,
    contact_name TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT NOT NULL,
    message TEXT,
    status TEXT DEFAULT 'pending',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  // New tables for enhanced functionality
  db.run(`CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    name TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('patient', 'practitioner', 'admin')),
    phone TEXT,
    clinic_name TEXT,
    profile_image TEXT,
    is_active BOOLEAN DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS appointments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    patient_id INTEGER NOT NULL,
    practitioner_id INTEGER,
    appointment_date DATETIME NOT NULL,
    session_type TEXT NOT NULL,
    status TEXT DEFAULT 'scheduled' CHECK(status IN ('scheduled', 'confirmed', 'completed', 'cancelled', 'rescheduled')),
    notes TEXT,
    feedback_id INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (patient_id) REFERENCES users(id),
    FOREIGN KEY (practitioner_id) REFERENCES users(id)
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS feedback (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    patient_id INTEGER NOT NULL,
    appointment_id INTEGER,
    mood TEXT CHECK(mood IN ('happy', 'neutral', 'sad')),
    rating INTEGER CHECK(rating >= 1 AND rating <= 5),
    notes TEXT,
    symptoms TEXT,
    improvements TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (patient_id) REFERENCES users(id),
    FOREIGN KEY (appointment_id) REFERENCES appointments(id)
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('email', 'sms', 'push', 'app')),
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    is_read BOOLEAN DEFAULT 0,
    sent_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS patient_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    patient_id INTEGER NOT NULL,
    file_name TEXT NOT NULL,
    file_path TEXT NOT NULL,
    file_type TEXT NOT NULL,
    file_size INTEGER,
    description TEXT,
    uploaded_by INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (patient_id) REFERENCES users(id),
    FOREIGN KEY (uploaded_by) REFERENCES users(id)
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    appointment_id INTEGER NOT NULL,
    amount DECIMAL(10,2) NOT NULL,
    currency TEXT DEFAULT 'INR',
    payment_method TEXT,
    transaction_id TEXT,
    status TEXT DEFAULT 'pending' CHECK(status IN ('pending', 'completed', 'failed', 'refunded')),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (appointment_id) REFERENCES appointments(id)
  )`);
});

// Email configuration (replace with your SMTP settings)
const transporter = nodemailer.createTransporter({
  host: 'smtp.gmail.com',
  port: 587,
  secure: false,
  auth: {
    user: process.env.EMAIL_USER || 'your-email@gmail.com',
    pass: process.env.EMAIL_PASS || 'your-app-password'
  }
});

// SMS configuration (Twilio)
const twilioClient = twilio(
  process.env.TWILIO_ACCOUNT_SID || 'your_twilio_account_sid',
  process.env.TWILIO_AUTH_TOKEN || 'your_twilio_auth_token'
);
const TWILIO_PHONE_NUMBER = process.env.TWILIO_PHONE_NUMBER || '+1234567890';

// Payment configuration (Razorpay for Indian payments)
const razorpay = new Razorpay({
  key_id: process.env.RAZORPAY_KEY_ID || 'your_razorpay_key_id',
  key_secret: process.env.RAZORPAY_KEY_SECRET || 'your_razorpay_key_secret'
});

// Session pricing configuration
const SESSION_PRICES = {
  'consultation': 1500,
  'abhyanga': 2500,
  'shirodhara': 3000,
  'panchakarma': 15000,
  'detox': 8000,
  'general': 2000
};

// Helper Functions

// Send SMS notification
const sendSMS = async (to, message) => {
  try {
    const result = await twilioClient.messages.create({
      body: message,
      from: TWILIO_PHONE_NUMBER,
      to: to
    });
    console.log('SMS sent successfully:', result.sid);
    return { success: true, messageId: result.sid };
  } catch (error) {
    console.error('SMS sending failed:', error);
    return { success: false, error: error.message };
  }
};

// Create Razorpay order
const createRazorpayOrder = async (amount, currency = 'INR', receipt) => {
  try {
    const options = {
      amount: amount * 100, // Razorpay expects amount in paise
      currency: currency,
      receipt: receipt,
      payment_capture: 1
    };
    
    const order = await razorpay.orders.create(options);
    return { success: true, order };
  } catch (error) {
    console.error('Razorpay order creation failed:', error);
    return { success: false, error: error.message };
  }
};

// Create Stripe payment intent
const createStripePaymentIntent = async (amount, currency = 'usd', metadata = {}) => {
  try {
    const paymentIntent = await stripe.paymentIntents.create({
      amount: amount * 100, // Stripe expects amount in cents
      currency: currency,
      metadata: metadata,
      automatic_payment_methods: {
        enabled: true,
      },
    });
    return { success: true, paymentIntent };
  } catch (error) {
    console.error('Stripe payment intent creation failed:', error);
    return { success: false, error: error.message };
  }
};

// Verify Razorpay payment
const verifyRazorpayPayment = async (razorpay_order_id, razorpay_payment_id, razorpay_signature) => {
  try {
    const crypto = require('crypto');
    const hmac = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET);
    hmac.update(razorpay_order_id + '|' + razorpay_payment_id);
    const generated_signature = hmac.digest('hex');
    
    if (generated_signature === razorpay_signature) {
      return { success: true, verified: true };
    } else {
      return { success: false, verified: false };
    }
  } catch (error) {
    console.error('Razorpay payment verification failed:', error);
    return { success: false, error: error.message };
  }
};

// Routes
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// Book a session endpoint
app.post('/api/book-session', (req, res) => {
  const { name, email, phone, preferred_date, session_type, message } = req.body;

  if (!name || !email || !preferred_date) {
    return res.status(400).json({ 
      success: false, 
      message: 'Name, email, and preferred date are required' 
    });
  }

  const stmt = db.prepare(`INSERT INTO bookings 
    (name, email, phone, preferred_date, session_type, message) 
    VALUES (?, ?, ?, ?, ?, ?)`);

  stmt.run([name, email, phone, preferred_date, session_type, message], function(err) {
    if (err) {
      console.error('Database error:', err);
      return res.status(500).json({ 
        success: false, 
        message: 'Failed to save booking' 
      });
    }

    // Send confirmation email
    const mailOptions = {
      from: process.env.EMAIL_USER || 'your-email@gmail.com',
      to: email,
      subject: 'AyurSutra - Session Booking Confirmation',
      html: `
        <h2>Booking Confirmation</h2>
        <p>Dear ${name},</p>
        <p>Thank you for booking a session with AyurSutra!</p>
        <p><strong>Booking Details:</strong></p>
        <ul>
          <li>Name: ${name}</li>
          <li>Email: ${email}</li>
          <li>Phone: ${phone || 'Not provided'}</li>
          <li>Preferred Date: ${preferred_date}</li>
          <li>Session Type: ${session_type || 'General Consultation'}</li>
        </ul>
        <p>We will contact you shortly to confirm your appointment.</p>
        <p>Best regards,<br>AyurSutra Team</p>
      `
    };

    transporter.sendMail(mailOptions, (error, info) => {
      if (error) {
        console.error('Email error:', error);
      } else {
        console.log('Confirmation email sent:', info.messageId);
      }
    });

    res.json({ 
      success: true, 
      message: 'Booking submitted successfully! We will contact you soon.',
      booking_id: this.lastID
    });
  });

  stmt.finalize();
});

// Request demo endpoint
app.post('/api/request-demo', (req, res) => {
  const { clinic_name, contact_name, email, phone, message } = req.body;

  if (!clinic_name || !contact_name || !email || !phone) {
    return res.status(400).json({ 
      success: false, 
      message: 'Clinic name, contact name, email, and phone are required' 
    });
  }

  const stmt = db.prepare(`INSERT INTO demos 
    (clinic_name, contact_name, email, phone, message) 
    VALUES (?, ?, ?, ?, ?)`);

  stmt.run([clinic_name, contact_name, email, phone, message], function(err) {
    if (err) {
      console.error('Database error:', err);
      return res.status(500).json({ 
        success: false, 
        message: 'Failed to save demo request' 
      });
    }

    // Send confirmation email
    const mailOptions = {
      from: process.env.EMAIL_USER || 'your-email@gmail.com',
      to: email,
      subject: 'AyurSutra - Demo Request Confirmation',
      html: `
        <h2>Demo Request Confirmation</h2>
        <p>Dear ${contact_name},</p>
        <p>Thank you for requesting a demo of AyurSutra for ${clinic_name}!</p>
        <p><strong>Demo Request Details:</strong></p>
        <ul>
          <li>Clinic Name: ${clinic_name}</li>
          <li>Contact Name: ${contact_name}</li>
          <li>Email: ${email}</li>
          <li>Phone: ${phone}</li>
          <li>Message: ${message || 'No additional message'}</li>
        </ul>
        <p>Our team will contact you within 24 hours to schedule your demo.</p>
        <p>Best regards,<br>AyurSutra Team</p>
      `
    };

    transporter.sendMail(mailOptions, (error, info) => {
      if (error) {
        console.error('Email error:', error);
      } else {
        console.log('Demo confirmation email sent:', info.messageId);
      }
    });

    res.json({ 
      success: true, 
      message: 'Demo request submitted successfully! We will contact you within 24 hours.',
      demo_id: this.lastID
    });
  });

  stmt.finalize();
});

// Get all bookings (admin endpoint)
app.get('/api/bookings', (req, res) => {
  db.all('SELECT * FROM bookings ORDER BY created_at DESC', (err, rows) => {
    if (err) {
      return res.status(500).json({ 
        success: false, 
        message: 'Failed to fetch bookings' 
      });
    }
    res.json({ success: true, bookings: rows });
  });
});

// Get all demo requests (admin endpoint)
app.get('/api/demos', (req, res) => {
  db.all('SELECT * FROM demos ORDER BY created_at DESC', (err, rows) => {
    if (err) {
      return res.status(500).json({ 
        success: false, 
        message: 'Failed to fetch demo requests' 
      });
    }
    res.json({ success: true, demos: rows });
  });
});

// Update booking status (admin endpoint)
app.put('/api/bookings/:id/status', (req, res) => {
  const { id } = req.params;
  const { status } = req.body;

  db.run('UPDATE bookings SET status = ? WHERE id = ?', [status, id], function(err) {
    if (err) {
      return res.status(500).json({ 
        success: false, 
        message: 'Failed to update booking status' 
      });
    }
    res.json({ success: true, message: 'Booking status updated' });
  });
});

// ==================== ENHANCED API ENDPOINTS ====================

// User Registration
app.post('/api/auth/register', async (req, res) => {
  const { email, password, name, role, phone, clinic_name } = req.body;

  if (!email || !password || !name || !role) {
    return res.status(400).json({ 
      success: false, 
      message: 'Email, password, name, and role are required' 
    });
  }

  try {
    const hashedPassword = await bcrypt.hash(password, 10);
    
    const stmt = db.prepare(`INSERT INTO users 
      (email, password_hash, name, role, phone, clinic_name) 
      VALUES (?, ?, ?, ?, ?, ?)`);

    stmt.run([email, hashedPassword, name, role, phone, clinic_name], function(err) {
      if (err) {
        if (err.message.includes('UNIQUE constraint failed')) {
          return res.status(400).json({ 
            success: false, 
            message: 'Email already registered' 
          });
        }
        return res.status(500).json({ 
          success: false, 
          message: 'Failed to create user' 
        });
      }

      const token = jwt.sign(
        { userId: this.lastID, email, role }, 
        JWT_SECRET, 
        { expiresIn: '7d' }
      );

      res.json({ 
        success: true, 
        message: 'User registered successfully',
        token,
        user: { id: this.lastID, email, name, role, phone, clinic_name }
      });
    });

    stmt.finalize();
  } catch (error) {
    res.status(500).json({ 
      success: false, 
      message: 'Server error' 
    });
  }
});

// User Login
app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).json({ 
      success: false, 
      message: 'Email and password are required' 
    });
  }

  db.get('SELECT * FROM users WHERE email = ? AND is_active = 1', [email], async (err, user) => {
    if (err) {
      return res.status(500).json({ 
        success: false, 
        message: 'Database error' 
      });
    }

    if (!user) {
      return res.status(401).json({ 
        success: false, 
        message: 'Invalid credentials' 
      });
    }

    try {
      const isValidPassword = await bcrypt.compare(password, user.password_hash);
      
      if (!isValidPassword) {
        return res.status(401).json({ 
          success: false, 
          message: 'Invalid credentials' 
        });
      }

      const token = jwt.sign(
        { userId: user.id, email: user.email, role: user.role }, 
        JWT_SECRET, 
        { expiresIn: '7d' }
      );

      res.json({ 
        success: true, 
        message: 'Login successful',
        token,
        user: { 
          id: user.id, 
          email: user.email, 
          name: user.name, 
          role: user.role, 
          phone: user.phone, 
          clinic_name: user.clinic_name,
          profile_image: user.profile_image
        }
      });
    } catch (error) {
      res.status(500).json({ 
        success: false, 
        message: 'Server error' 
      });
    }
  });
});

// Create Appointment
app.post('/api/appointments', authenticateToken, (req, res) => {
  const { patient_id, practitioner_id, appointment_date, session_type, notes } = req.body;

  if (!patient_id || !appointment_date || !session_type) {
    return res.status(400).json({ 
      success: false, 
      message: 'Patient ID, appointment date, and session type are required' 
    });
  }

  const stmt = db.prepare(`INSERT INTO appointments 
    (patient_id, practitioner_id, appointment_date, session_type, notes) 
    VALUES (?, ?, ?, ?, ?)`);

  stmt.run([patient_id, practitioner_id, appointment_date, session_type, notes], function(err) {
    if (err) {
      console.error('Database error:', err);
      return res.status(500).json({ 
        success: false, 
        message: 'Failed to create appointment' 
      });
    }

    // Send notification
    const notificationStmt = db.prepare(`INSERT INTO notifications 
      (user_id, type, title, message) 
      VALUES (?, 'app', 'New Appointment Scheduled', ?)`);
    
    const message = `Your appointment for ${session_type} has been scheduled for ${appointment_date}`;
    notificationStmt.run([patient_id, message]);
    notificationStmt.finalize();

    res.json({ 
      success: true, 
      message: 'Appointment created successfully',
      appointment_id: this.lastID
    });
  });

  stmt.finalize();
});

// Get User Appointments
app.get('/api/appointments', authenticateToken, (req, res) => {
  const { user_id, role } = req.user;
  let query, params;

  if (role === 'patient') {
    query = `SELECT a.*, u.name as practitioner_name, u.clinic_name 
             FROM appointments a 
             LEFT JOIN users u ON a.practitioner_id = u.id 
             WHERE a.patient_id = ? 
             ORDER BY a.appointment_date DESC`;
    params = [user_id];
  } else if (role === 'practitioner') {
    query = `SELECT a.*, u.name as patient_name, u.phone as patient_phone 
             FROM appointments a 
             LEFT JOIN users u ON a.patient_id = u.id 
             WHERE a.practitioner_id = ? 
             ORDER BY a.appointment_date DESC`;
    params = [user_id];
  } else {
    query = `SELECT a.*, p.name as patient_name, pr.name as practitioner_name 
             FROM appointments a 
             LEFT JOIN users p ON a.patient_id = p.id 
             LEFT JOIN users pr ON a.practitioner_id = pr.id 
             ORDER BY a.appointment_date DESC`;
    params = [];
  }

  db.all(query, params, (err, rows) => {
    if (err) {
      return res.status(500).json({ 
        success: false, 
        message: 'Failed to fetch appointments' 
      });
    }
    res.json({ success: true, appointments: rows });
  });
});

// Submit Patient Feedback
app.post('/api/feedback', authenticateToken, (req, res) => {
  const { appointment_id, mood, rating, notes, symptoms, improvements } = req.body;
  const { user_id, role } = req.user;

  if (role !== 'patient') {
    return res.status(403).json({ 
      success: false, 
      message: 'Only patients can submit feedback' 
    });
  }

  const stmt = db.prepare(`INSERT INTO feedback 
    (patient_id, appointment_id, mood, rating, notes, symptoms, improvements) 
    VALUES (?, ?, ?, ?, ?, ?, ?)`);

  stmt.run([user_id, appointment_id, mood, rating, notes, symptoms, improvements], function(err) {
    if (err) {
      console.error('Database error:', err);
      return res.status(500).json({ 
        success: false, 
        message: 'Failed to submit feedback' 
      });
    }

    // Update appointment with feedback
    db.run('UPDATE appointments SET feedback_id = ? WHERE id = ?', [this.lastID, appointment_id]);

    res.json({ 
      success: true, 
      message: 'Feedback submitted successfully',
      feedback_id: this.lastID
    });
  });

  stmt.finalize();
});

// Get Patient Feedback (for practitioners)
app.get('/api/feedback', authenticateToken, (req, res) => {
  const { user_id, role } = req.user;

  if (role === 'patient') {
    // Patients can see their own feedback
    const query = `SELECT f.*, a.session_type, a.appointment_date 
                   FROM feedback f 
                   JOIN appointments a ON f.appointment_id = a.id 
                   WHERE f.patient_id = ? 
                   ORDER BY f.created_at DESC`;
    
    db.all(query, [user_id], (err, rows) => {
      if (err) {
        return res.status(500).json({ 
          success: false, 
          message: 'Failed to fetch feedback' 
        });
      }
      res.json({ success: true, feedback: rows });
    });
  } else if (role === 'practitioner') {
    // Practitioners can see feedback for their patients
    const query = `SELECT f.*, p.name as patient_name, a.session_type, a.appointment_date 
                   FROM feedback f 
                   JOIN appointments a ON f.appointment_id = a.id 
                   JOIN users p ON f.patient_id = p.id 
                   WHERE a.practitioner_id = ? 
                   ORDER BY f.created_at DESC`;
    
    db.all(query, [user_id], (err, rows) => {
      if (err) {
        return res.status(500).json({ 
          success: false, 
          message: 'Failed to fetch feedback' 
        });
      }
      res.json({ success: true, feedback: rows });
    });
  } else {
    res.status(403).json({ 
      success: false, 
      message: 'Access denied' 
    });
  }
});

// Upload Patient Files
app.post('/api/upload', authenticateToken, upload.single('file'), (req, res) => {
  const { user_id, role } = req.user;
  const { patient_id, description } = req.body;

  if (!req.file) {
    return res.status(400).json({ 
      success: false, 
      message: 'No file uploaded' 
    });
  }

  // Only practitioners and admins can upload files for patients
  if (role !== 'practitioner' && role !== 'admin') {
    return res.status(403).json({ 
      success: false, 
      message: 'Only practitioners can upload files' 
    });
  }

  const stmt = db.prepare(`INSERT INTO patient_files 
    (patient_id, file_name, file_path, file_type, file_size, description, uploaded_by) 
    VALUES (?, ?, ?, ?, ?, ?, ?)`);

  stmt.run([
    patient_id, 
    req.file.originalname, 
    req.file.path, 
    req.file.mimetype, 
    req.file.size, 
    description, 
    user_id
  ], function(err) {
    if (err) {
      console.error('Database error:', err);
      return res.status(500).json({ 
        success: false, 
        message: 'Failed to save file information' 
      });
    }

    res.json({ 
      success: true, 
      message: 'File uploaded successfully',
      file_id: this.lastID,
      file_path: req.file.path
    });
  });

  stmt.finalize();
});

// Get Patient Files
app.get('/api/files/:patient_id', authenticateToken, (req, res) => {
  const { user_id, role } = req.user;
  const { patient_id } = req.params;

  // Patients can see their own files, practitioners can see their patients' files
  if (role === 'patient' && parseInt(patient_id) !== user_id) {
    return res.status(403).json({ 
      success: false, 
      message: 'Access denied' 
    });
  }

  const query = `SELECT pf.*, u.name as uploaded_by_name 
                 FROM patient_files pf 
                 LEFT JOIN users u ON pf.uploaded_by = u.id 
                 WHERE pf.patient_id = ? 
                 ORDER BY pf.created_at DESC`;

  db.all(query, [patient_id], (err, rows) => {
    if (err) {
      return res.status(500).json({ 
        success: false, 
        message: 'Failed to fetch files' 
      });
    }
    res.json({ success: true, files: rows });
  });
});

// Get Analytics Dashboard Data
app.get('/api/analytics', authenticateToken, (req, res) => {
  const { user_id, role } = req.user;

  if (role !== 'practitioner' && role !== 'admin') {
    return res.status(403).json({ 
      success: false, 
      message: 'Access denied' 
    });
  }

  // Get appointment statistics
  const appointmentQuery = role === 'admin' 
    ? `SELECT status, COUNT(*) as count FROM appointments GROUP BY status`
    : `SELECT status, COUNT(*) as count FROM appointments WHERE practitioner_id = ? GROUP BY status`;

  // Get feedback statistics
  const feedbackQuery = role === 'admin'
    ? `SELECT mood, COUNT(*) as count FROM feedback GROUP BY mood`
    : `SELECT f.mood, COUNT(*) as count 
       FROM feedback f 
       JOIN appointments a ON f.appointment_id = a.id 
       WHERE a.practitioner_id = ? 
       GROUP BY f.mood`;

  const params = role === 'admin' ? [] : [user_id];

  db.all(appointmentQuery, params, (err, appointmentStats) => {
    if (err) {
      return res.status(500).json({ 
        success: false, 
        message: 'Failed to fetch appointment statistics' 
      });
    }

    db.all(feedbackQuery, params, (err, feedbackStats) => {
      if (err) {
        return res.status(500).json({ 
          success: false, 
          message: 'Failed to fetch feedback statistics' 
        });
      }

      res.json({ 
        success: true, 
        analytics: {
          appointments: appointmentStats,
          feedback: feedbackStats
        }
      });
    });
  });
});

// Get Notifications
app.get('/api/notifications', authenticateToken, (req, res) => {
  const { user_id } = req.user;

  const query = `SELECT * FROM notifications 
                 WHERE user_id = ? 
                 ORDER BY created_at DESC 
                 LIMIT 50`;

  db.all(query, [user_id], (err, rows) => {
    if (err) {
      return res.status(500).json({ 
        success: false, 
        message: 'Failed to fetch notifications' 
      });
    }
    res.json({ success: true, notifications: rows });
  });
});

// Mark Notification as Read
app.put('/api/notifications/:id/read', authenticateToken, (req, res) => {
  const { id } = req.params;
  const { user_id } = req.user;

  db.run('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?', 
    [id, user_id], function(err) {
    if (err) {
      return res.status(500).json({ 
        success: false, 
        message: 'Failed to update notification' 
      });
    }
    res.json({ success: true, message: 'Notification marked as read' });
  });
});

// ==================== PAYMENT & SMS ENDPOINTS ====================

// Get session pricing
app.get('/api/pricing', (req, res) => {
  res.json({ 
    success: true, 
    pricing: SESSION_PRICES,
    currency: 'INR'
  });
});

// Create Razorpay order for payment
app.post('/api/payments/create-order', authenticateToken, async (req, res) => {
  const { appointment_id, session_type, amount } = req.body;
  const { user_id } = req.user;

  if (!appointment_id || !session_type) {
    return res.status(400).json({ 
      success: false, 
      message: 'Appointment ID and session type are required' 
    });
  }

  // Get the price for the session type
  const sessionAmount = amount || SESSION_PRICES[session_type] || SESSION_PRICES['general'];
  const receipt = `ayursutra_${appointment_id}_${Date.now()}`;

  try {
    const orderResult = await createRazorpayOrder(sessionAmount, 'INR', receipt);
    
    if (!orderResult.success) {
      return res.status(500).json({ 
        success: false, 
        message: 'Failed to create payment order',
        error: orderResult.error
      });
    }

    // Save payment record
    const stmt = db.prepare(`INSERT INTO payments 
      (appointment_id, amount, currency, transaction_id, status) 
      VALUES (?, ?, ?, ?, ?)`);

    stmt.run([appointment_id, sessionAmount, 'INR', orderResult.order.id, 'pending'], function(err) {
      if (err) {
        console.error('Database error:', err);
        return res.status(500).json({ 
          success: false, 
          message: 'Failed to save payment record' 
        });
      }

      res.json({ 
        success: true, 
        message: 'Payment order created successfully',
        order: orderResult.order,
        payment_id: this.lastID
      });
    });

    stmt.finalize();
  } catch (error) {
    res.status(500).json({ 
      success: false, 
      message: 'Payment order creation failed',
      error: error.message
    });
  }
});

// Verify Razorpay payment
app.post('/api/payments/verify', authenticateToken, async (req, res) => {
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature, payment_id } = req.body;

  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
    return res.status(400).json({ 
      success: false, 
      message: 'Payment verification data is required' 
    });
  }

  try {
    const verificationResult = await verifyRazorpayPayment(
      razorpay_order_id, 
      razorpay_payment_id, 
      razorpay_signature
    );

    if (!verificationResult.success || !verificationResult.verified) {
      return res.status(400).json({ 
        success: false, 
        message: 'Payment verification failed' 
      });
    }

    // Update payment status
    db.run('UPDATE payments SET status = ?, transaction_id = ? WHERE id = ?', 
      ['completed', razorpay_payment_id, payment_id], function(err) {
      if (err) {
        console.error('Database error:', err);
        return res.status(500).json({ 
          success: false, 
          message: 'Failed to update payment status' 
        });
      }

      // Update appointment status to confirmed
      db.run('UPDATE appointments SET status = ? WHERE id = (SELECT appointment_id FROM payments WHERE id = ?)', 
        ['confirmed', payment_id], function(err) {
        if (err) {
          console.error('Database error:', err);
        }
      });

      res.json({ 
        success: true, 
        message: 'Payment verified and completed successfully',
        payment_status: 'completed'
      });
    });
  } catch (error) {
    res.status(500).json({ 
      success: false, 
      message: 'Payment verification failed',
      error: error.message
    });
  }
});

// Create Stripe payment intent (for international payments)
app.post('/api/payments/create-stripe-intent', authenticateToken, async (req, res) => {
  const { appointment_id, session_type, amount, currency = 'usd' } = req.body;
  const { user_id } = req.user;

  if (!appointment_id || !session_type) {
    return res.status(400).json({ 
      success: false, 
      message: 'Appointment ID and session type are required' 
    });
  }

  const sessionAmount = amount || SESSION_PRICES[session_type] || SESSION_PRICES['general'];
  
  // Convert INR to USD if needed (simplified conversion)
  const convertedAmount = currency === 'usd' ? Math.round(sessionAmount / 83) : sessionAmount;

  try {
    const paymentIntentResult = await createStripePaymentIntent(
      convertedAmount, 
      currency, 
      { appointment_id: appointment_id.toString(), user_id: user_id.toString() }
    );

    if (!paymentIntentResult.success) {
      return res.status(500).json({ 
        success: false, 
        message: 'Failed to create payment intent',
        error: paymentIntentResult.error
      });
    }

    res.json({ 
      success: true, 
      message: 'Payment intent created successfully',
      client_secret: paymentIntentResult.paymentIntent.client_secret,
      payment_intent_id: paymentIntentResult.paymentIntent.id
    });
  } catch (error) {
    res.status(500).json({ 
      success: false, 
      message: 'Payment intent creation failed',
      error: error.message
    });
  }
});

// Send SMS notification
app.post('/api/sms/send', authenticateToken, async (req, res) => {
  const { phone_number, message, user_id: target_user_id } = req.body;
  const { user_id, role } = req.user;

  if (!phone_number || !message) {
    return res.status(400).json({ 
      success: false, 
      message: 'Phone number and message are required' 
    });
  }

  // Only practitioners and admins can send SMS
  if (role !== 'practitioner' && role !== 'admin') {
    return res.status(403).json({ 
      success: false, 
      message: 'Only practitioners and admins can send SMS' 
    });
  }

  try {
    const smsResult = await sendSMS(phone_number, message);

    if (!smsResult.success) {
      return res.status(500).json({ 
        success: false, 
        message: 'Failed to send SMS',
        error: smsResult.error
      });
    }

    // Save notification record
    if (target_user_id) {
      const stmt = db.prepare(`INSERT INTO notifications 
        (user_id, type, title, message, sent_at) 
        VALUES (?, 'sms', 'SMS Notification', ?)`);
      
      stmt.run([target_user_id, message], function(err) {
        if (err) {
          console.error('Database error:', err);
        }
      });
      stmt.finalize();
    }

    res.json({ 
      success: true, 
      message: 'SMS sent successfully',
      message_id: smsResult.messageId
    });
  } catch (error) {
    res.status(500).json({ 
      success: false, 
      message: 'SMS sending failed',
      error: error.message
    });
  }
});

// Send appointment reminder SMS
app.post('/api/sms/appointment-reminder', authenticateToken, async (req, res) => {
  const { appointment_id } = req.body;
  const { user_id, role } = req.user;

  if (!appointment_id) {
    return res.status(400).json({ 
      success: false, 
      message: 'Appointment ID is required' 
    });
  }

  // Get appointment details
  const query = `SELECT a.*, u.name as patient_name, u.phone as patient_phone, pr.name as practitioner_name
                 FROM appointments a 
                 LEFT JOIN users u ON a.patient_id = u.id 
                 LEFT JOIN users pr ON a.practitioner_id = pr.id 
                 WHERE a.id = ?`;

  db.get(query, [appointment_id], async (err, appointment) => {
    if (err) {
      return res.status(500).json({ 
        success: false, 
        message: 'Failed to fetch appointment details' 
      });
    }

    if (!appointment) {
      return res.status(404).json({ 
        success: false, 
        message: 'Appointment not found' 
      });
    }

    if (!appointment.patient_phone) {
      return res.status(400).json({ 
        success: false, 
        message: 'Patient phone number not available' 
      });
    }

    const reminderMessage = `Hi ${appointment.patient_name}, this is a reminder that you have an appointment for ${appointment.session_type} scheduled for ${appointment.appointment_date}. Please arrive 15 minutes early. - AyurSutra`;

    try {
      const smsResult = await sendSMS(appointment.patient_phone, reminderMessage);

      if (!smsResult.success) {
        return res.status(500).json({ 
          success: false, 
          message: 'Failed to send reminder SMS',
          error: smsResult.error
        });
      }

      // Save notification record
      const stmt = db.prepare(`INSERT INTO notifications 
        (user_id, type, title, message, sent_at) 
        VALUES (?, 'sms', 'Appointment Reminder', ?)`);
      
      stmt.run([appointment.patient_id, reminderMessage], function(err) {
        if (err) {
          console.error('Database error:', err);
        }
      });
      stmt.finalize();

      res.json({ 
        success: true, 
        message: 'Appointment reminder sent successfully',
        message_id: smsResult.messageId
      });
    } catch (error) {
      res.status(500).json({ 
        success: false, 
        message: 'Reminder SMS sending failed',
        error: error.message
      });
    }
  });
});

// Get payment history
app.get('/api/payments/history', authenticateToken, (req, res) => {
  const { user_id, role } = req.user;

  let query, params;

  if (role === 'patient') {
    query = `SELECT p.*, a.session_type, a.appointment_date, pr.name as practitioner_name
             FROM payments p 
             JOIN appointments a ON p.appointment_id = a.id 
             LEFT JOIN users pr ON a.practitioner_id = pr.id 
             WHERE a.patient_id = ? 
             ORDER BY p.created_at DESC`;
    params = [user_id];
  } else if (role === 'practitioner') {
    query = `SELECT p.*, a.session_type, a.appointment_date, u.name as patient_name
             FROM payments p 
             JOIN appointments a ON p.appointment_id = a.id 
             LEFT JOIN users u ON a.patient_id = u.id 
             WHERE a.practitioner_id = ? 
             ORDER BY p.created_at DESC`;
    params = [user_id];
  } else {
    query = `SELECT p.*, a.session_type, a.appointment_date, 
                    u.name as patient_name, pr.name as practitioner_name
             FROM payments p 
             JOIN appointments a ON p.appointment_id = a.id 
             LEFT JOIN users u ON a.patient_id = u.id 
             LEFT JOIN users pr ON a.practitioner_id = pr.id 
             ORDER BY p.created_at DESC`;
    params = [];
  }

  db.all(query, params, (err, rows) => {
    if (err) {
      return res.status(500).json({ 
        success: false, 
        message: 'Failed to fetch payment history' 
      });
    }
    res.json({ success: true, payments: rows });
  });
});

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({ 
    success: true, 
    message: 'AyurSutra API is running',
    timestamp: new Date().toISOString()
  });
});

// Start server
app.listen(PORT, () => {
  console.log(`AyurSutra server running on port ${PORT}`);
  console.log(`Visit: http://localhost:${PORT}`);
});

// Graceful shutdown
process.on('SIGINT', () => {
  console.log('\nShutting down server...');
  db.close((err) => {
    if (err) {
      console.error('Error closing database:', err);
    } else {
      console.log('Database connection closed.');
    }
    process.exit(0);
  });
});
