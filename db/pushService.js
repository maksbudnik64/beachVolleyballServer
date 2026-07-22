import pool from './pool.js';
import webpush from 'web-push';

// ==================== VAPID ключи для push-уведомлений ====================

const vapidKeys = {
    publicKey: 'BA-yiyExjgCju6zua_tX6jCj7Peg-nvlHT-DgK7t0DW8WywNViFrBnTlD7onibvFo_t-XF5S78Abg-lCJWC9jBk',
    privateKey: 'n0hwg8RQwO8QL7rFIgevuD_EsF-JiSaAEff2D8oenhc'
};

webpush.setVapidDetails(
    'mailto:your-email@example.com',
    vapidKeys.publicKey,
    vapidKeys.privateKey
);

// ==================== Получение подписчиков ====================

/**
 * Получение подписчиков, подписанных на уведомления о событии
 */
export async function getSubscribersForEvent(eventId) {
    const [rows] = await pool.query(
        `SELECT u.userId, u.pushSubscription, u.name, u.surname
         FROM users u
         JOIN eventParticipants ep ON ep.userId = u.userId
         WHERE ep.eventId = ? 
         AND u.notificationsEnabled = TRUE 
         AND u.pushSubscription IS NOT NULL`,
        [eventId]
    );
    return rows;
}

/**
 * Получение всех пользователей с включенными уведомлениями
 */
export async function getAllSubscribers() {
    const [rows] = await pool.query(
        `SELECT userId, pushSubscription, name, surname
         FROM users 
         WHERE notificationsEnabled = TRUE 
         AND pushSubscription IS NOT NULL`
    );
    return rows;
}

/**
 * Получение организатора события с данными для уведомлений
 */
export async function getEventOrganizer(eventId) {
    const [rows] = await pool.query(
        `SELECT u.userId, u.pushSubscription, u.notificationsEnabled, u.name, u.surname
         FROM users u
         JOIN events e ON e.creatorId = u.userId
         WHERE e.eventId = ?`,
        [eventId]
    );
    return rows[0] || null;
}

/**
 * Получение push-подписки пользователя
 */
export async function getUserPushSubscription(userId) {
    const [rows] = await pool.query(
        'SELECT pushSubscription FROM users WHERE userId = ?',
        [userId]
    );
    return rows[0]?.pushSubscription || null;
}

// ==================== Отправка уведомлений ====================

/**
 * Отправка одного push-уведомления
 * При ошибке 410/404 удаляет невалидную подписку
 */
export async function sendPushNotification(subscription, payload) {
    if (!subscription) {
        return { success: false, error: 'No subscription' };
    }
    
    try {
        const sub = typeof subscription === 'string' 
            ? JSON.parse(subscription) 
            : subscription;
            
        await webpush.sendNotification(
            sub,
            JSON.stringify(payload)
        );
        return { success: true };
    } catch (error) {
        console.error('Error sending notification:', error);
        
        // Удаление невалидной подписки
        if (error.statusCode === 410 || error.statusCode === 404) {
            await deleteInvalidSubscription(subscription);
        }
        
        return { success: false, error: error.message };
    }
}

/**
 * Отправка уведомлений списку пользователей
 */
export async function sendNotificationsToUsers(users, payload) {
    const results = [];
    for (const user of users) {
        if (user.pushSubscription) {
            const result = await sendPushNotification(user.pushSubscription, payload);
            results.push({ 
                userId: user.userId, 
                success: result.success,
                error: result.error
            });
        }
    }
    return results;
}

/**
 * Отправка уведомления всем подписчикам
 */
export async function sendNotificationToAll(payload) {
    const subscribers = await getAllSubscribers();
    return await sendNotificationsToUsers(subscribers, payload);
}

// ==================== Управление подписками ====================

/**
 * Сохранение или удаление push-подписки пользователя
 */
export async function savePushSubscription(userId, subscription) {
    await pool.query(
        'UPDATE users SET pushSubscription = ? WHERE userId = ?',
        [subscription ? JSON.stringify(subscription) : null, userId]
    );
}

/**
 * Удаление невалидной подписки из базы данных
 */
export async function deleteInvalidSubscription(subscription) {
    const subString = typeof subscription === 'string' 
        ? subscription 
        : JSON.stringify(subscription);
        
    await pool.query(
        'UPDATE users SET pushSubscription = NULL WHERE pushSubscription = ?',
        [subString]
    );
}

// ==================== Настройки уведомлений ====================

/**
 * Обновление настроек уведомлений пользователя
 */
export async function updateNotificationSettings(userId, enabled) {
    await pool.query(
        'UPDATE users SET notificationsEnabled = ? WHERE userId = ?',
        [enabled, userId]
    );
}

/**
 * Получение настроек уведомлений пользователя
 */
export async function getNotificationSettings(userId) {
    const [rows] = await pool.query(
        'SELECT notificationsEnabled FROM users WHERE userId = ?',
        [userId]
    );
    return rows[0]?.notificationsEnabled ?? true;
}

// ==================== Вспомогательные функции ====================

/**
 * Получение публичного VAPID ключа для клиентской подписки
 */
export function getVapidPublicKey() {
    return vapidKeys.publicKey;
}