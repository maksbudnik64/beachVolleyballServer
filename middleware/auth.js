import { getSession } from '../db/userService.js';

/**
 * Middleware для проверки авторизации пользователя
 * Извлекает sessionId из cookies, проверяет его валидность
 * и добавляет данные пользователя в req.user
 */
export async function requireAuth(req, res, next) {
    const sessionId = req.cookies?.sessionId;

    if (!sessionId) {
        return res.status(401).json({ 
            success: false, 
            message: 'Не авторизован' 
        });
    }

    const session = await getSession(sessionId);

    if (!session) {
        res.clearCookie('sessionId');
        return res.status(401).json({ 
            success: false, 
            message: 'Сессия истекла' 
        });
    }

    req.user = session;
    next();
}