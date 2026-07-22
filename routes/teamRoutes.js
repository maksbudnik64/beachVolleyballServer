import { Router } from 'express';
import { getEventById } from '../db/eventService.js';
import {
    upsertParticipation,
    registerTeam,
    getEventTeams,
    updateTeamStatus,
    removeWholeTeam,
    updateApplicationStatus,
    getApplications
} from '../db/participantService.js';
import { requireAuth } from '../middleware/auth.js';
import { requireEventOrganizer } from '../middleware/eventAccess.js';
import { asyncHandler } from '../middleware/errorHandler.js';

const teamRouter = Router({ mergeParams: true });

// ==================== Маршруты для управления командами и участниками ====================

/**
 * Участие в событии (требуется авторизация)
 * Поддерживает статусы: confirmed, application, blocked, none
 * Для закрытых событий подтверждение только организатором
 */
teamRouter.post('/participate', requireAuth, asyncHandler(async (req, res) => {
    const { eventId } = req.params;
    const { status, userId: targetUserId } = req.body;
    const currentUserId = req.user.userId;

    const event = await getEventById(eventId);
    if (!event) {
        return res.status(404).json({ 
            success: false, 
            message: 'Event not found' 
        });
    }

    // Проверка для закрытых событий (только организатор может подтверждать)
    if (event.accessType === 'application' && status === 'confirmed' && event.creatorId !== currentUserId) {
        return res.status(403).json({ 
            success: false, 
            message: 'Only the organizer can confirm participation' 
        });
    }

    const effectiveUserId = targetUserId || currentUserId;

    // Проверка прав для изменения статусов других пользователей
    if (effectiveUserId !== currentUserId || status === 'blocked') {
        if (event.creatorId !== currentUserId) {
            return res.status(403).json({ 
                success: false, 
                message: 'Only the organizer can perform this action' 
            });
        }
        if (status === 'blocked' && effectiveUserId === currentUserId) {
            return res.status(400).json({ 
                success: false, 
                message: 'Cannot block yourself' 
            });
        }
    }

    // Удаление участия или обновление статуса
    let result;
    if (status === 'none') {
        result = event.eventType === 'tournament'
            ? await removeWholeTeam(eventId, effectiveUserId)
            : await upsertParticipation(eventId, effectiveUserId, status);
    } else {
        result = await upsertParticipation(eventId, effectiveUserId, status);
    }

    res.status(result.success ? 200 : 400).json(result);
}));

/**
 * Регистрация команды (требуется авторизация)
 * Статус определяется типом доступа события
 */
teamRouter.post('/team', requireAuth, asyncHandler(async (req, res) => {
    const { eventId } = req.params;
    const { partners } = req.body;

    if (!partners?.length) {
        return res.status(400).json({ 
            success: false, 
            message: 'Partners not specified' 
        });
    }

    const event = await getEventById(eventId);
    if (!event) {
        return res.status(404).json({ 
            success: false, 
            message: 'Event not found' 
        });
    }

    const initialStatus = event.accessType === 'application' ? 'application' : 'confirmed';
    const result = await registerTeam(eventId, req.user.userId, partners, initialStatus);

    res.status(result.success ? 201 : 400).json(result);
}));

/** Получение всех команд события (публичный) */
teamRouter.get('/teams', asyncHandler(async (req, res) => {
    const teams = await getEventTeams(req.params.eventId);
    res.json({ success: true, teams });
}));

/** Обновление статуса команды (требует прав организатора) */
teamRouter.put('/team/:teamId/status', requireAuth, requireEventOrganizer(), asyncHandler(async (req, res) => {
    await updateTeamStatus(req.params.eventId, req.params.teamId, req.body.status);
    res.json({ success: true });
}));

/** Получение заявок на участие (требуется авторизация) */
teamRouter.get('/applications', requireAuth, asyncHandler(async (req, res) => {
    const applications = await getApplications(req.params.eventId);
    res.json({ success: true, applications });
}));

/**
 * Обработка заявки пользователя (требуется авторизация)
 * Статусы: confirmed, declined
 */
teamRouter.put('/application/:userId', requireAuth, asyncHandler(async (req, res) => {
    const { eventId, userId } = req.params;
    const { status } = req.body;

    if (!status || !['confirmed', 'declined'].includes(status)) {
        return res.status(400).json({ 
            success: false, 
            message: 'Invalid status' 
        });
    }

    const result = await updateApplicationStatus(eventId, parseInt(userId), req.user.userId, status);
    res.status(result.success ? 200 : 400).json(result);
}));

export default teamRouter;