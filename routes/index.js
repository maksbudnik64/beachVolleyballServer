import { Router } from 'express';
import pool from '../db/pool.js'; 
import userRouter from './userRoutes.js';
import eventRouter from './eventRoutes.js';
import teamRouter from './teamRoutes.js';
import tournamentRouter from './tournamentRoutes.js';
import matchRouter from './matchRoutes.js';
import pushRouter from './pushRoutes.js';

const apiRouter = Router();

// ✅ ТЕСТ БД
apiRouter.get('/db-test', async (req, res) => {
    try {
        // Проверка подключения к БД
        const [result] = await pool.query('SELECT 1 as test');
        res.json({ 
            success: true, 
            message: '✅ База данных работает!',
            result: result
        });
    } catch (error) {
        console.error('❌ Ошибка БД:', error);
        res.status(500).json({ 
            success: false, 
            message: '❌ Ошибка подключения к БД',
            error: error.message
        });
    }
});

// Монтирование всех маршрутов API
apiRouter.use('/', userRouter);           // Корневые маршруты пользователей
apiRouter.use('/push', pushRouter);       // Push-уведомления
apiRouter.use('/events', eventRouter);    // Управление событиями
apiRouter.use('/events/:eventId', teamRouter);       // Команды в рамках события
apiRouter.use('/events/:eventId', tournamentRouter); // Турниры в рамках события
apiRouter.use('/events/:eventId/matches', matchRouter); // Матчи в рамках события

export default apiRouter;