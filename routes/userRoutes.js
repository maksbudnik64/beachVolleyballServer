import { Router } from 'express';
import bcrypt from 'bcrypt';
import {
    createUser,
    getUserByEmail,
    getPublicUserById,
    createSession,
    getSession,
    deleteSession,
    getUsers,
    updateUser,
    searchUsers
} from '../db/userService.js';
import { requireAuth } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errorHandler.js';

const userRouter = Router();

// ==================== Маршруты для управления пользователями ====================

/** Регистрация нового пользователя */
userRouter.post('/registration', asyncHandler(async (req, res) => {
    const result = await createUser(req.body);
    if (!result.success) {
        return res.status(409).json(result);
    }

    const sessionId = await createSession(result.user.userId);
    res.cookie('sessionId', sessionId, {
        httpOnly: true,
        secure: false,
        sameSite: 'lax',
        maxAge: 30 * 24 * 60 * 60 * 1000 // 30 дней
    });

    res.status(201).json(result);
}));

/** Вход в систему */
userRouter.post('/login', asyncHandler(async (req, res) => {
    const { email, password } = req.body;
    
    if (!email || !password) {
        return res.status(400).json({ 
            success: false, 
            message: 'Email and password are required' 
        });
    }

    const user = await getUserByEmail(email);
    if (!user) {
        return res.status(404).json({ 
            success: false, 
            message: 'User not found' 
        });
    }

    const validPassword = await bcrypt.compare(password, user.password);
    if (!validPassword) {
        return res.status(401).json({ 
            success: false, 
            message: 'Invalid password' 
        });
    }

    const sessionId = await createSession(user.userId);
    res.cookie('sessionId', sessionId, {
        httpOnly: true,
        secure: false,
        sameSite: 'lax',
        maxAge: 30 * 24 * 60 * 60 * 1000 // 30 дней
    });

    const { password: _, ...userWithoutPassword } = user;
    res.json({ success: true, user: userWithoutPassword });
}));

/** Проверка текущей сессии */
userRouter.get('/me', asyncHandler(async (req, res) => {
    const sessionId = req.cookies.sessionId;
    if (!sessionId) {
        return res.status(401).json({ 
            success: false, 
            message: 'Not authorized' 
        });
    }

    const session = await getSession(sessionId);
    if (!session) {
        res.clearCookie('sessionId');
        return res.status(401).json({ 
            success: false, 
            message: 'Session expired' 
        });
    }

    res.json({ success: true, user: session });
}));

/** Получение публичных данных пользователя по ID */
userRouter.get('/user/:id', asyncHandler(async (req, res) => {
    const userId = parseInt(req.params.id);
    if (isNaN(userId)) {
        return res.status(400).json({ 
            success: false, 
            message: 'Invalid ID' 
        });
    }

    const user = await getPublicUserById(userId);
    if (!user) {
        return res.status(404).json({ 
            success: false, 
            message: 'User not found' 
        });
    }

    // Проверка, является ли текущий пользователь владельцем профиля
    let isOwner = false;
    const sessionId = req.cookies?.sessionId;
    if (sessionId) {
        const session = await getSession(sessionId);
        if (session && session.userId === userId) {
            isOwner = true;
        }
    }

    res.json({ success: true, user, isOwner });
}));

/** Выход из системы (удаление сессии) */
userRouter.post('/logout', asyncHandler(async (req, res) => {
    if (req.cookies?.sessionId) {
        await deleteSession(req.cookies.sessionId);
    }
    res.clearCookie('sessionId');
    res.json({ 
        success: true, 
        message: 'Logged out successfully' 
    });
}));

/** Получение списка всех пользователей (публичный) */
userRouter.get('/users/list', asyncHandler(async (req, res) => {
    const users = await getUsers();
    res.json({ success: true, users });
}));

/** Поиск пользователей по запросу (публичный) */
userRouter.get('/users/search', asyncHandler(async (req, res) => {
    const query = req.query.q?.trim();
    const users = query ? await searchUsers(query) : [];
    res.json({ success: true, users });
}));

/** Обновление профиля пользователя (требуется авторизация) */
userRouter.put('/user/:id', requireAuth, asyncHandler(async (req, res) => {
    const userId = parseInt(req.params.id);
    
    if (req.user.userId !== userId) {
        return res.status(403).json({ 
            success: false, 
            message: 'No permission to edit this profile' 
        });
    }

    const result = await updateUser(userId, req.body);
    res.status(result.success ? 200 : 400).json(result);
}));

export default userRouter;