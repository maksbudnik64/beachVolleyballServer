import { Router } from 'express';
import userRouter from './userRoutes.js';
import eventRouter from './eventRoutes.js';
import teamRouter from './teamRoutes.js';
import tournamentRouter from './tournamentRoutes.js';
import matchRouter from './matchRoutes.js';
import pushRouter from './pushRoutes.js';

const apiRouter = Router();

// Монтирование всех маршрутов API
apiRouter.use('/', userRouter);           // Корневые маршруты пользователей
apiRouter.use('/push', pushRouter);       // Push-уведомления
apiRouter.use('/events', eventRouter);    // Управление событиями
apiRouter.use('/events/:eventId', teamRouter);       // Команды в рамках события
apiRouter.use('/events/:eventId', tournamentRouter); // Турниры в рамках события
apiRouter.use('/events/:eventId/matches', matchRouter); // Матчи в рамках события

export default apiRouter;