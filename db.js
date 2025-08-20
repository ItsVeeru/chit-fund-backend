require('dotenv').config();
const { Pool } = require('pg');

console.log('DB.JS - DATABASE_URL:', process.env.DATABASE_URL);

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 10000,
  idleTimeoutMillis: 30000,
  max: 5,
  allowExitOnIdle: true
});

console.log('DB.JS - Pool config created');

module.exports = pool;