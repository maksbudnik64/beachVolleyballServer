import { Router } from 'express';
import { createEvent, getEvents, getEventById, updateEvent } from '../db/eventService.js';
import { getUserStatuses, getAllEventParticipants } from '../db/participantService.js';
import { requireAuth } from '../middleware/auth.js';
import { requireEventOrganizer } from '../middleware/eventAccess.js';
import { asyncHandler } from '../middleware/errorHandler.js';

const eventRouter = Router();

// ==================== Публичные маршруты ====================

/** Получение всех событий с фильтрацией по типу */
eventRouter.get('/', asyncHandler(async (req, res) => {
    const events = await getEvents(req.query.type);
    res.json({ success: true, events });
}));

/** Получение статусов пользователя для списка событий */
eventRouter.get('/statuses', requireAuth, asyncHandler(async (req, res) => {
    let eventIds = req.query.eventIds;
    if (!eventIds) {
        return res.json({ success: true, statuses: [] });
    }

    eventIds = eventIds.split(',').map(Number).filter(id => !isNaN(id));
    const statuses = await getUserStatuses(req.user.userId, eventIds);
    res.json({ success: true, statuses });
}));

/** Получение конкретного события по ID */
eventRouter.get('/:eventId', asyncHandler(async (req, res) => {
    const event = await getEventById(req.params.eventId);
    if (!event) {
        return res.status(404).json({ success: false, message: 'Event not found' });
    }
    res.json({ success: true, event });
}));

/** Получение всех участников события */
eventRouter.get('/:eventId/all-participants', asyncHandler(async (req, res) => {
    const participants = await getAllEventParticipants(req.params.eventId);
    res.json({ success: true, participants });
}));

// ==================== Защищенные маршруты ====================

/** Создание нового события (требуется авторизация) */
eventRouter.post('/create', requireAuth, asyncHandler(async (req, res) => {
    const { eventDate, eventTime } = req.body;
    const eventDateTime = new Date(`${eventDate}T${eventTime}`);

    if (eventDateTime <= new Date()) {
        return res.status(400).json({ 
            success: false, 
            message: 'Event date and time cannot be in the past' 
        });
    }

    const result = await createEvent(req.user.userId, req.body);
    res.status(result.success ? 201 : 400).json(result);
}));

/** Обновление события (требуется авторизация и права организатора) */
eventRouter.put('/:eventId', requireAuth, requireEventOrganizer(), asyncHandler(async (req, res) => {
    const result = await updateEvent(req.params.eventId, req.body);
    res.status(result.success ? 200 : 400).json(result);
}));

export default eventRouter;