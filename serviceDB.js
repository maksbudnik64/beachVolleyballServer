import mysql from 'mysql2'
import crypto from 'crypto'
import bcrypt from 'bcrypt'

const pool = mysql.createPool({
    host: 'localhost',
    user: 'root',
    password: 'Buzova_bomba27112006',
    database: 'beachvolleyballdb'
}).promise()

// ===== ПОЛЬЗОВАТЕЛИ =====

export async function getUsers() {
    const [rows] = await pool.query("SELECT * FROM users")
    return rows
}

export async function getUserById(id) {
    const [rows] = await pool.query(
        `SELECT * FROM users WHERE userId = ?`,
        [id]
    )
    return rows[0]
}

export async function getUserByEmail(email) {
    const [rows] = await pool.query(
        'SELECT * FROM users WHERE email = ?',
        [email]
    )
    return rows[0] || null
}

export async function createUser(user) {
    const { name, surname, gender, email, password, city, age, height, position, level } = user

    const existing = await getUserByEmail(email)

    if (existing) {
        return { success: false, message: 'Пользователь с таким email уже существует' }
    }

    const hashedPassword = await bcrypt.hash(password, 10)
    const safeAge = age === '' || age === undefined ? null : age
    const safeHeight = height === '' || height === undefined ? null : height
    const safeCity = city || null
    const safePosition = position || null
    const safeLevel = level || null

    const [result] = await pool.query(
        `INSERT INTO users (name, surname, gender, email, password, city, age, height, position, level)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [name, surname, gender, email, hashedPassword, safeCity, safeAge, safeHeight, safePosition, safeLevel]
    )

    const newUser = await getUserById(result.insertId)

    return { success: true, message: 'Пользователь успешно зарегистрирован', user: newUser }
}

// ===== СЕССИИ =====

export async function createSession(userId) {
    const sessionId = crypto.randomUUID()

    await pool.query(
        'INSERT INTO sessions (sessionId, userId) VALUES (?, ?)',
        [sessionId, userId]
    )

    return sessionId
}

export async function getSession(sessionId) {
    const [rows] = await pool.query(
        `SELECT s.sessionId, u.userId, u.name, u.surname, u.email, u.elo, u.level
         FROM sessions s
         JOIN users u ON u.userId = s.userId
         WHERE s.sessionId = ? AND s.expiresAt > NOW()`,
        [sessionId]
    )
    return rows[0] || null
}

export async function deleteSession(sessionId) {
    await pool.query('DELETE FROM sessions WHERE sessionId = ?', [sessionId])
}

export async function extendSession(sessionId) {
    await pool.query(
        'UPDATE sessions SET expiresAt = DATE_ADD(NOW(), INTERVAL 7 DAY) WHERE sessionId = ?',
        [sessionId]
    )
}

export default pool