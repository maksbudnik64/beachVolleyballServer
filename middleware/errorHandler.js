/**
 * Обертка для обработки асинхронных middleware/роутов
 * Автоматически передает ошибки в errorHandler
 */
export function asyncHandler(fn) {
    return (req, res, next) => {
        Promise.resolve(fn(req, res, next)).catch(next);
    };
}

/**
 * Централизованный обработчик ошибок
 * Логирует ошибку и возвращает стандартизированный ответ клиенту
 */
export function errorHandler(err, req, res, next) {
    console.error('Server error:', err.message || err);
    res.status(500).json({ 
        success: false, 
        message: 'Internal server error' 
    });
}