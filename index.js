import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import path from 'path';
import { fileURLToPath } from 'url';
import apiRouter from './routes/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const port = 5000;
const app = express();

// Настройка CORS для взаимодействия с клиентской частью
app.use(cors({
    origin: 'http://localhost:5000',
    credentials: true
}));

app.use(express.json());
app.use(cookieParser());

// Монтирование API маршрутов
app.use('/api', apiRouter);

// Статические файлы клиентского приложения
app.use(express.static(path.join(__dirname, '../BeachVolleyball')));

app.listen(port, '0.0.0.0', () => console.log(`SERVER STARTED ON PORT ${port}`));