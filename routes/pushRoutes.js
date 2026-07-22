import { Router } from 'express';
import {
    savePushSubscription,
    updateNotificationSettings,
    getNotificationSettings,
    getVapidPublicKey
} from '../db/pushService.js';
import { requireAuth } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errorHandler.js';

const pushRouter = Router();

// ==================== Маршруты для push-уведомлений ====================

/** Получение публичного VAPID ключа для подписки */
pushRouter.get('/vapid-public-key', asyncHandler(async (req, res) => {
    res.json({ 
        success: true, 
        publicKey: getVapidPublicKey() 
    });
}));

/** 
 * Сохранение или удаление push-подписки пользователя
 * Если subscription передан - сохраняется, если null - удаляется
 */
pushRouter.post('/subscribe', requireAuth, asyncHandler(async (req, res) => {
    const { subscription } = req.body;
    
    // Удаление подписки
    if (!subscription) {
        await savePushSubscription(req.user.userId, null);
        return res.json({ 
            success: true, 
            message: 'Subscription removed' 
        });
    }
    
    // Валидация данных подписки
    if (!subscription.endpoint || !subscription.keys) {
        return res.status(400).json({ 
            success: false, 
            message: 'Invalid subscription data' 
        });
    }
    
    await savePushSubscription(req.user.userId, subscription);
    res.json({ 
        success: true, 
        message: 'Subscription saved' 
    });
}));

/** Получение настроек уведомлений пользователя */
pushRouter.get('/settings', requireAuth, asyncHandler(async (req, res) => {
    const enabled = await getNotificationSettings(req.user.userId);
    res.json({ success: true, enabled });
}));

/** Обновление настроек уведомлений */
pushRouter.put('/settings', requireAuth, asyncHandler(async (req, res) => {
    const { enabled } = req.body;
    
    if (typeof enabled !== 'boolean') {
        return res.status(400).json({ 
            success: false, 
            message: 'Invalid value. Expected boolean' 
        });
    }
    
    await updateNotificationSettings(req.user.userId, enabled);
    res.json({ success: true, enabled });
}));

export default pushRouter;