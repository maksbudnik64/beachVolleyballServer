import pool from './pool.js';
import crypto from 'crypto';
import bcrypt from 'bcrypt';

// ==================== Сервис управления пользователями и сессиями ====================

// -------------------- Пользователи --------------------

/**
 * Получение списка всех пользователей (только основные данные)
 */
export async function getUsers() {
    const [rows] = await pool.query(
        'SELECT userId, name, surname FROM users ORDER BY name'
    );
    return rows;
}

/**
 * Получение полных данных пользователя по ID
 */
export async function getUserById(id) {
    const [rows] = await pool.query(
        'SELECT * FROM users WHERE userId = ?', 
        [id]
    );
    return rows[0];
}

/**
 * Получение публичных данных пользователя (без пароля)
 */
export async function getPublicUserById(userId) {
    const [rows] = await pool.query(
        `SELECT userId, name, surname, gender, email, city, dateOfBirth, height, position, level, elo, createdAt
         FROM users WHERE userId = ?`,
        [userId]
    );
    return rows[0] || null;
}

/**
 * Получение пользователя по email (для аутентификации)
 */
export async function getUserByEmail(email) {
    const [rows] = await pool.query(
        'SELECT * FROM users WHERE email = ?', 
        [email]
    );
    return rows[0] || null;
}

/**
 * Создание нового пользователя
 * Проверяет минимальную длину имени/фамилии и уникальность email
 */
export async function createUser(user) {
    const {
        name, surname, gender, email, password,
        city, dateOfBirth, height, position, level
    } = user;

    // Валидация имени и фамилии
    if (!name || name.trim().length < 2) {
        return { success: false, message: 'Name must be at least 2 characters' };
    }
    if (!surname || surname.trim().length < 2) {
        return { success: false, message: 'Surname must be at least 2 characters' };
    }

    const existing = await getUserByEmail(email);
    if (existing) {
        return { success: false, message: 'User with this email already exists' };
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const safeCity = city || null;
    const safeDateOfBirth = dateOfBirth || null;
    const safeHeight = height === '' || height === undefined ? null : height;
    const safePosition = position || null;
    const safeLevel = level || null;

    const [result] = await pool.query(
        `INSERT INTO users (name, surname, gender, email, password, city, dateOfBirth, height, position, level)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [name.trim(), surname.trim(), gender, email, hashedPassword, safeCity, safeDateOfBirth, safeHeight, safePosition, safeLevel]
    );

    const newUser = await getUserById(result.insertId);
    return { 
        success: true, 
        message: 'User registered successfully', 
        user: newUser 
    };
}

/**
 * Обновление данных пользователя
 * При смене пароля требуется проверка старого
 */
export async function updateUser(userId, data) {
    const {
        name, surname, gender, city, dateOfBirth, height, position, level,
        oldPassword, newPassword
    } = data;

    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        // Обновление основных данных
        await connection.query(
            `UPDATE users SET 
                name = ?, surname = ?, gender = ?, city = ?,
                dateOfBirth = ?, height = ?, position = ?, level = ?
             WHERE userId = ?`,
            [name, surname, gender, city || null, dateOfBirth || null,
             height || null, position || null, level || null, userId]
        );

        // Обновление пароля при наличии
        if (newPassword) {
            const [[user]] = await connection.query(
                'SELECT password FROM users WHERE userId = ?',
                [userId]
            );
            const valid = await bcrypt.compare(oldPassword, user.password);
            if (!valid) {
                await connection.rollback();
                return { success: false, message: 'Invalid old password' };
            }

            const hashed = await bcrypt.hash(newPassword, 10);
            await connection.query(
                'UPDATE users SET password = ? WHERE userId = ?',
                [hashed, userId]
            );
        }

        await connection.commit();

        const updatedUser = await getPublicUserById(userId);
        return { success: true, user: updatedUser };
    } catch (error) {
        await connection.rollback();
        console.error('Error updating user:', error);
        return { success: false, message: 'Error saving changes' };
    } finally {
        connection.release();
    }
}

/**
 * Поиск пользователей по имени или фамилии
 */
export async function searchUsers(query) {
    const [rows] = await pool.query(
        `SELECT userId, name, surname FROM users
         WHERE name LIKE ? OR surname LIKE ?
         LIMIT 5`,
        [`%${query}%`, `%${query}%`]
    );
    return rows;
}

// -------------------- Сессии --------------------

/**
 // Создание новой сессии для пользователя
 */
export async function createSession(userId) {
    const sessionId = crypto.randomUUID();

    await pool.query(
        'INSERT INTO sessions (sessionId, userId) VALUES (?, ?)',
        [sessionId, userId]
    );

    return sessionId;
}

/**
 * Получение сессии с данными пользователя
 * Проверяет, что сессия не истекла
 */
export async function getSession(sessionId) {
    const [rows] = await pool.query(
        `SELECT s.sessionId, u.userId, u.name, u.surname, u.email, u.elo, u.level, u.position
         FROM sessions s
         JOIN users u ON u.userId = s.userId
         WHERE s.sessionId = ? AND s.expiresAt > NOW()`,
        [sessionId]
    );

    return rows[0] || null;
}

/**
 * Удаление сессии (выход из системы)
 */
export async function deleteSession(sessionId) {
    await pool.query(
        'DELETE FROM sessions WHERE sessionId = ?', 
        [sessionId]
    );
}