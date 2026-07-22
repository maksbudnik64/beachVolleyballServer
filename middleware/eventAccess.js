import { getEventById } from '../db/eventService.js';

/**
 * Фабрика middleware для проверки прав организатора события
 * Проверяет существование события и соответствие создателя текущему пользователю
 * @returns {Function} Middleware-функция
 */
export function requireEventOrganizer() {
    return async (req, res, next) => {
        const { eventId } = req.params;

        const event = await getEventById(eventId);
        if (!event) {
            return res.status(404).json({ 
                success: false, 
                message: 'Event not found' 
            });
        }

        if (event.creatorId !== req.user.userId) {
            return res.status(403).json({ 
                success: false, 
                message: 'Only the organizer can perform this action' 
            });
        }

        req.event = event;
        next();
    };
}