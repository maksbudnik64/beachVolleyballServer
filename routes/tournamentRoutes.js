import { Router } from 'express';
import { activateTournament, deleteTournament } from '../db/tournamentService.js';
import { requireAuth } from '../middleware/auth.js';
import { requireEventOrganizer } from '../middleware/eventAccess.js';
import { asyncHandler } from '../middleware/errorHandler.js';

const tournamentRouter = Router({ mergeParams: true });

// ==================== Маршруты для управления турниром ====================

/**
 * Запуск турнира (требуется авторизация и права организатора)
 * Проверяет текущий статус турнира перед активацией
 */
tournamentRouter.put('/start', requireAuth, requireEventOrganizer(), asyncHandler(async (req, res) => {
    const status = req.event.tournamentStatus;

    // Проверка на уже запущенный турнир
    if (status === 'groupStage' || status === 'playoff') {
        return res.status(400).json({
            success: false,
            message: 'Tournament is already running!',
            redirect: `/activeTournament.html?id=${req.params.eventId}`
        });
    }

    // Проверка на завершенный турнир
    if (status === 'finished') {
        return res.status(400).json({ 
            success: false, 
            message: 'Tournament is already finished!' 
        });
    }

    const result = await activateTournament(req.params.eventId, req.body);
    res.status(result.success ? 200 : 400).json(result);
}));

/**
 * Завершение/удаление турнира (требуется авторизация и права организатора)
 */
tournamentRouter.delete('/finish', requireAuth, requireEventOrganizer(), asyncHandler(async (req, res) => {
    const result = await deleteTournament(req.params.eventId);
    res.status(result.success ? 200 : 400).json(result);
}));

export default tournamentRouter;