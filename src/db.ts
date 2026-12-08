import mysql from 'mysql2/promise';

export function createPool() {
  const { DB_HOST = '127.0.0.1', DB_PORT = '3306', DB_USER, DB_PASSWORD = '', DB_NAME } = process.env;
  if (!DB_USER || !DB_NAME) throw new Error('DB_USER and DB_NAME must be set in .env');
  return mysql.createPool({
    host: DB_HOST,
    port: Number(DB_PORT),
    user: DB_USER,
    password: DB_PASSWORD,
    database: DB_NAME,
    timezone: 'Z', // all values are UTC
    charset: 'utf8mb4',
    connectionLimit: 4,
    // Without FOUND_ROWS, ON DUPLICATE KEY UPDATE id=id reports 0 affected rows for
    // duplicates, so affectedRows is exactly the number of newly inserted rows.
    flags: ['-FOUND_ROWS'],
  });
}
