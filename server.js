const express = require('express');
const cors = require('cors');
const pool = require('./db');
require('dotenv').config();
console.log('DATABASE_URL:', process.env.DATABASE_URL);

const app = express();
const PORT = process.env.PORT || 5000;

// Middleware
app.use(cors());
app.use(express.json());

// ========================================
// CHIT FUND API ENDPOINTS
// ========================================

// Test endpoint for API
app.get('/api/test', (req, res) => {
  res.json({ 
    message: 'Chit Fund API is working!',
    timestamp: new Date().toISOString()
  });
});

// ========================================
// MEMBERS API ENDPOINTS
// ========================================

// Get all members
app.get('/api/members', async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM members ORDER BY created_at DESC');
    res.json(result.rows);
  } catch (err) {
    console.error('Error fetching members:', err);
    res.status(500).json({ error: err.message });
  }
});

// Add new member
app.post('/api/members', async (req, res) => {
  try {
    const { name, phone, city, user_id = 1 } = req.body;
    
    if (!name || !phone || !city) {
      return res.status(400).json({ error: 'Name, phone, and city are required' });
    }

    const result = await pool.query(
      'INSERT INTO members (user_id, name, phone, city) VALUES ($1, $2, $3, $4) RETURNING *',
      [user_id, name, phone, city]
    );
    
    res.status(201).json(result.rows[0]);
  } catch (err) {
    if (err.code === '23505') { // Unique constraint violation
      res.status(400).json({ error: 'Phone number already exists' });
    } else {
      console.error('Error adding member:', err);
      res.status(500).json({ error: err.message });
    }
  }
});

// Update member
app.put('/api/members/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { name, phone, city } = req.body;

    const result = await pool.query(
      'UPDATE members SET name = $1, phone = $2, city = $3 WHERE id = $4 RETURNING *',
      [name, phone, city, id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Member not found' });
    }

    res.json(result.rows[0]);
  } catch (err) {
    console.error('Error updating member:', err);
    res.status(500).json({ error: err.message });
  }
});

// Delete member
app.delete('/api/members/:id', async (req, res) => {
  try {
    const { id } = req.params;

    // Check if member is in any chit groups
    const chitCheck = await pool.query(
      'SELECT COUNT(*) FROM chit_members WHERE member_id = $1',
      [id]
    );

    if (parseInt(chitCheck.rows[0].count) > 0) {
      return res.status(400).json({ 
        error: 'Cannot delete member - they are part of active chit groups!' 
      });
    }

    const result = await pool.query('DELETE FROM members WHERE id = $1 RETURNING *', [id]);
    
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Member not found' });
    }

    res.json({ message: 'Member deleted successfully' });
  } catch (err) {
    console.error('Error deleting member:', err);
    res.status(500).json({ error: err.message });
  }
});

// Search members
app.get('/api/members/search', async (req, res) => {
  try {
    const { q } = req.query;
    
    if (!q) {
      return res.json([]);
    }

    const result = await pool.query(
      'SELECT * FROM members WHERE name ILIKE $1 OR phone ILIKE $2 ORDER BY name',
      [`%${q}%`, `%${q}%`]
    );
    
    res.json(result.rows);
  } catch (err) {
    console.error('Error searching members:', err);
    res.status(500).json({ error: err.message });
  }
});

// ========================================
// CHIT GROUPS API ENDPOINTS
// ========================================

// Get all chit groups
app.get('/api/chit-groups', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT cg.*, 
             COUNT(cm.id) as member_count,
             SUM(cm.slots) as total_slots_used
      FROM chit_groups cg
      LEFT JOIN chit_members cm ON cg.id = cm.chit_group_id
      GROUP BY cg.id
      ORDER BY cg.created_at DESC
    `);
    
    res.json(result.rows);
  } catch (err) {
    console.error('Error fetching chit groups:', err);
    res.status(500).json({ error: err.message });
  }
});

// Get chit group with members
app.get('/api/chit-groups/:id', async (req, res) => {
  try {
    const { id } = req.params;

    // Get chit group details
    const chitResult = await pool.query('SELECT * FROM chit_groups WHERE id = $1', [id]);
    
    if (chitResult.rows.length === 0) {
      return res.status(404).json({ error: 'Chit group not found' });
    }

    // Get members in this chit group
    const membersResult = await pool.query(`
      SELECT m.*, cm.slots, cm.has_won, cm.won_month
      FROM members m
      JOIN chit_members cm ON m.id = cm.member_id
      WHERE cm.chit_group_id = $1
      ORDER BY m.name
    `, [id]);

    // Get auctions for this chit group
    const auctionsResult = await pool.query(`
      SELECT a.*, m.name as winner_name
      FROM auctions a
      LEFT JOIN members m ON a.winner_member_id = m.id
      WHERE a.chit_group_id = $1
      ORDER BY a.month
    `, [id]);

    const chitGroup = {
      ...chitResult.rows[0],
      members: membersResult.rows,
      auctions: auctionsResult.rows
    };

    res.json(chitGroup);
  } catch (err) {
    console.error('Error fetching chit group:', err);
    res.status(500).json({ error: err.message });
  }
});

// Create new chit group
app.post('/api/chit-groups', async (req, res) => {
  try {
    const { 
      name, 
      value, 
      duration, 
      total_slots, 
      commission_rate, 
      member_slots,
      user_id = 1 
    } = req.body;

    if (!name || !value || !duration || !total_slots || !commission_rate) {
      return res.status(400).json({ error: 'All chit group details are required' });
    }

    // Start transaction
    await pool.query('BEGIN');

    // Create chit group
    const chitResult = await pool.query(`
      INSERT INTO chit_groups (user_id, name, value, duration, total_slots, commission_rate)
      VALUES ($1, $2, $3, $4, $5, $6) RETURNING *
    `, [user_id, name, value, duration, total_slots, commission_rate]);

    const chitGroupId = chitResult.rows[0].id;

    // Add members to chit group
    if (member_slots && typeof member_slots === 'object') {
      for (const [memberId, slots] of Object.entries(member_slots)) {
        await pool.query(`
          INSERT INTO chit_members (chit_group_id, member_id, slots)
          VALUES ($1, $2, $3)
        `, [chitGroupId, memberId, slots]);
      }
    }

    await pool.query('COMMIT');

    res.status(201).json(chitResult.rows[0]);
  } catch (err) {
    await pool.query('ROLLBACK');
    console.error('Error creating chit group:', err);
    res.status(500).json({ error: err.message });
  }
});

// ========================================
// AUCTIONS API ENDPOINTS
// ========================================

// Conduct auction
app.post('/api/auctions', async (req, res) => {
  try {
    const {
      chit_group_id,
      winner_member_id,
      month,
      bid_amount,
      auction_date
    } = req.body;

    if (!chit_group_id || !winner_member_id || !month || !bid_amount || !auction_date) {
      return res.status(400).json({ error: 'All auction details are required' });
    }

    // Get chit group details
    const chitResult = await pool.query('SELECT * FROM chit_groups WHERE id = $1', [chit_group_id]);
    const chitGroup = chitResult.rows[0];

    // Calculate auction amounts
    const commission_amount = (chitGroup.value * chitGroup.commission_rate) / 100;
    const net_bid_amount = bid_amount - commission_amount;
    const each_slot_profit = net_bid_amount / chitGroup.duration;
    const monthly_payment_per_slot = chitGroup.value / chitGroup.duration;
    const each_slot_payment = monthly_payment_per_slot - each_slot_profit;
    const winner_gets_per_slot = chitGroup.value - bid_amount - each_slot_payment;

    // Start transaction
    await pool.query('BEGIN');

    // Create auction record
    const auctionResult = await pool.query(`
      INSERT INTO auctions (
        chit_group_id, winner_member_id, month, bid_amount, 
        commission_amount, each_slot_payment, winner_gets_per_slot, auction_date
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *
    `, [
      chit_group_id, winner_member_id, month, bid_amount,
      commission_amount, each_slot_payment, winner_gets_per_slot, auction_date
    ]);

    // Mark member as winner
    await pool.query(`
      UPDATE chit_members 
      SET has_won = true, won_month = $1 
      WHERE chit_group_id = $2 AND member_id = $3
    `, [month, chit_group_id, winner_member_id]);

    // Create payment records for all members
    const membersResult = await pool.query(
      'SELECT member_id, slots FROM chit_members WHERE chit_group_id = $1',
      [chit_group_id]
    );

    for (const member of membersResult.rows) {
      const expected_amount = each_slot_payment * member.slots;
      
      await pool.query(`
        INSERT INTO payments (chit_group_id, member_id, auction_id, expected_amount)
        VALUES ($1, $2, $3, $4)
      `, [chit_group_id, member.member_id, auctionResult.rows[0].id, expected_amount]);
    }

    // Update chit group current month
    await pool.query(
      'UPDATE chit_groups SET current_month = current_month + 1 WHERE id = $1',
      [chit_group_id]
    );

    await pool.query('COMMIT');

    res.status(201).json(auctionResult.rows[0]);
  } catch (err) {
    await pool.query('ROLLBACK');
    console.error('Error conducting auction:', err);
    res.status(500).json({ error: err.message });
  }
});

// ========================================
// PAYMENTS API ENDPOINTS
// ========================================

// Get payments for a chit group
app.get('/api/payments/:chit_group_id', async (req, res) => {
  try {
    const { chit_group_id } = req.params;

    const result = await pool.query(`
      SELECT p.*, m.name as member_name, a.month
      FROM payments p
      JOIN members m ON p.member_id = m.id
      JOIN auctions a ON p.auction_id = a.id
      WHERE p.chit_group_id = $1
      ORDER BY a.month, m.name
    `, [chit_group_id]);

    res.json(result.rows);
  } catch (err) {
    console.error('Error fetching payments:', err);
    res.status(500).json({ error: err.message });
  }
});

// Update payment status
app.put('/api/payments/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { status, paid_amount, payment_date } = req.body;

    const result = await pool.query(`
      UPDATE payments 
      SET status = $1, paid_amount = $2, payment_date = $3
      WHERE id = $4 RETURNING *
    `, [status, paid_amount || 0, payment_date, id]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Payment not found' });
    }

    res.json(result.rows[0]);
  } catch (err) {
    console.error('Error updating payment:', err);
    res.status(500).json({ error: err.message });
  }
});

// ========================================
// EXISTING UTILITY ROUTES
// ========================================

// Create tables (keeping your existing route)
app.get('/create-tables', async (req, res) => {
  const { Client } = require('pg');
  
  try {
    console.log('Creating tables with fresh connections...');
    
    // Create fresh client for each operation
    const client = new Client({
      connectionString: process.env.DATABASE_URL,
      ssl: {
        rejectUnauthorized: false
      }
    });

    await client.connect();
    console.log('Connected to database');

    // Create Members table
    console.log('Creating members table...');
    await client.query(`
      CREATE TABLE IF NOT EXISTS members (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        phone VARCHAR(20) NOT NULL UNIQUE,
        city VARCHAR(255) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Members table created');

    // Create Chits table  
    console.log('Creating chits table...');
    await client.query(`
      CREATE TABLE IF NOT EXISTS chits (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        value INTEGER NOT NULL,
        total_slots DECIMAL(5,1) NOT NULL,
        duration INTEGER NOT NULL,
        current_month INTEGER DEFAULT 1,
        commission DECIMAL(5,2) NOT NULL,
        status VARCHAR(20) DEFAULT 'ACTIVE',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Chits table created');

    // Create Chit Members table
    console.log('Creating chit_members table...');
    await client.query(`
      CREATE TABLE IF NOT EXISTS chit_members (
        id SERIAL PRIMARY KEY,
        chit_id INTEGER REFERENCES chits(id) ON DELETE CASCADE,
        member_id INTEGER REFERENCES members(id) ON DELETE CASCADE,
        slots DECIMAL(5,1) DEFAULT 1,
        has_won BOOLEAN DEFAULT FALSE,
        won_month INTEGER,
        joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(chit_id, member_id)
      )
    `);
    console.log('✅ Chit_members table created');

    // Create Auctions table
    console.log('Creating auctions table...');
    await client.query(`
      CREATE TABLE IF NOT EXISTS auctions (
        id SERIAL PRIMARY KEY,
        chit_id INTEGER REFERENCES chits(id) ON DELETE CASCADE,
        month INTEGER NOT NULL,
        bidder_member_id INTEGER REFERENCES members(id),
        bid_amount INTEGER NOT NULL,
        commission_amount DECIMAL(10,2),
        each_slot_profit DECIMAL(10,2),
        each_slot_payment DECIMAL(10,2),
        winner_gets_per_slot DECIMAL(10,2),
        monthly_payment_per_slot DECIMAL(10,2),
        net_bid_amount DECIMAL(10,2),
        auction_date DATE NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(chit_id, month)
      )
    `);
    console.log('✅ Auctions table created');

    // Create Payments table
    console.log('Creating payments table...');
    await client.query(`
      CREATE TABLE IF NOT EXISTS payments (
        id SERIAL PRIMARY KEY,
        chit_id INTEGER REFERENCES chits(id) ON DELETE CASCADE,
        member_id INTEGER REFERENCES members(id) ON DELETE CASCADE,
        month INTEGER NOT NULL,
        status VARCHAR(10) DEFAULT 'PENDING',
        expected_payment DECIMAL(10,2),
        amount_paid DECIMAL(10,2) DEFAULT 0,
        payment_date DATE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(chit_id, member_id, month)
      )
    `);
    console.log('✅ Payments table created');

    await client.end();
    console.log('🎉 ALL TABLES CREATED SUCCESSFULLY!');
    
    res.json({ 
      message: 'Database tables created successfully!',
      tables: ['members', 'chits', 'chit_members', 'auctions', 'payments'],
      success: true
    });

  } catch (err) {
    console.error('❌ Error creating tables:', err.message);
    res.status(500).json({ 
      error: err.message,
      success: false 
    });
  }
});

// Seed with sample data (optional)
app.get('/seed-data', async (req, res) => {
  try {
    // Insert sample members (same as your React app default data)
    for (let i = 1; i <= 20; i++) {
      await pool.query(`
        INSERT INTO members (name, phone, city) 
        VALUES ($1, $2, $3) 
        ON CONFLICT (phone) DO NOTHING
      `, [`Member ${i}`, `9876543${String(i + 9).padStart(3, '0')}`, `City ${i}`]);
    }

    console.log('Sample data seeded successfully!');
    res.json({ 
      message: 'Sample data inserted successfully!',
      inserted: '20 sample members'
    });

  } catch (err) {
    console.error('Error seeding data:', err);
    res.status(500).json({ error: err.message });
  }
});

// Test database connection
app.get('/test-db', async (req, res) => {
  try {
    console.log('Testing database connection...');
    const result = await pool.query('SELECT NOW()');
    console.log('Database connected successfully!');
    res.json({ 
      message: 'Database connected!', 
      time: result.rows[0].now 
    });
  } catch (err) {
    console.error('Database connection error:', err.message);
    console.error('Full error:', err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/', (req, res) => {
  res.json({ message: 'Chit Fund Backend is running!' });
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});