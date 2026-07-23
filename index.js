import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import path from 'path';
import { fileURLToPath } from 'url';
import apiRouter from './routes/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const port = 10027;
const app = express();

app.use(cors({
    origin: ['https://beachprotool.test.808.by', 'https://www.beachprotool.test.808.by', 'http://localhost:5000'],
    credentials: true
}));

app.use(express.json({ limit: '10mb' }));
app.use(cookieParser());

// API маршруты
app.use('/api', apiRouter);

// Статика
const staticPath = path.join(__dirname, 'beachVolleyball');
console.log(`📁 Static path: ${staticPath}`);

app.use(express.static(staticPath));

// ✅ ИСПРАВЛЕНО: вместо app.get('*') используем app.use()
// Отдаем index.html для всех маршрутов, которые не API и не статика
app.use((req, res, next) => {
    // Если запрос начинается с /api - пропускаем (уже обработано)
    if (req.path.startsWith('/api')) {
        return next();
    }
    // Отдаем index.html
    res.sendFile(path.join(staticPath, 'index.html'));
});

// Обработчик ошибок
app.use((err, req, res, next) => {
    console.error('❌ Error:', err);
    res.status(500).json({ 
        success: false, 
        message: 'Internal server error' 
    });
});

app.listen(port, '0.0.0.0', () => {
    console.log(`✅ Server started on port ${port}`);
    console.log(`📁 Static path: ${staticPath}`);
});