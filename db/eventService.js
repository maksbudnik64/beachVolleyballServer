import pool from './pool.js';
import { sendNotificationToAll } from './pushService.js';

// ==================== Сервис управления событиями ====================

/**
 * Создание нового события
 * Для турниров также создает запись в таблице tournaments
 * Отправляет push-уведомления всем пользователям
 */
export async function createEvent(creatorId, data) {
    const {
        eventType, title, eventDate, eventTime,
        duration, format, level, maxPlayers,
        location, description, accessType,
        tournamentGender, tournamentFormat
    } = data;

    const safeDuration = duration || 2;
    const safeDescription = description || null;
    const safeMaxPlayers = maxPlayers ? Number(maxPlayers) : 40;

    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        const [eventResult] = await connection.query(
            `INSERT INTO events 
            (creatorId, eventType, title, eventDate, eventTime, duration, format, level, maxPlayers, location, description, accessType)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [creatorId, eventType, title, eventDate, eventTime, safeDuration, format, level, safeMaxPlayers, location, safeDescription, accessType || 'open']
        );

        const eventId = eventResult.insertId;

        // Создание турнирной записи для событий типа tournament
        if (eventType === 'tournament') {
            const safeGender = tournamentGender || 'Мужской';
            const safeTournamentFormat = tournamentFormat || 'Групповой этап + плей-офф';
            await connection.query(
                `INSERT INTO tournaments (eventId, gender, format, status) VALUES (?, ?, ?, 'registration')`,
                [eventId, safeGender, safeTournamentFormat]
            );
        }

        await connection.commit();

        // Отправка push-уведомлений о новом событии
        try {
            const [creatorRows] = await pool.query(
                'SELECT name, surname FROM users WHERE userId = ?',
                [creatorId]
            );
            const creatorName = creatorRows[0] 
                ? `${creatorRows[0].name} ${creatorRows[0].surname}`
                : 'Organizer';

            const eventDateTime = `${eventDate} at ${eventTime}`;
            
            await sendNotificationToAll({
                title: `🏐 New event: ${title}`,
                body: `${creatorName} created event "${title}" on ${eventDateTime}`,
                url: `/events.html`,
                eventId: eventId
            });
            
            console.log(`✅ Notifications sent for event ${eventId} (${title})`);
        } catch (pushError) {
            // Не прерываем создание события при ошибке уведомлений
            console.error('❌ Failed to send push notifications:', pushError);
        }

        return { success: true, message: 'Event created', eventId };
    } catch (error) {
        await connection.rollback();
        console.error('Error creating event:', error);
        return { success: false, message: 'Error creating event' };
    } finally {
        connection.release();
    }
}

/**
 * Получение списка событий с фильтрацией по типу
 * Включает данные организатора, турнирные параметры и количество участников
 */
export async function getEvents(typeFilter = null) {
    let query = `
        SELECT e.*,
               u.name AS creatorName,
               u.surname AS creatorSurname,
               t.gender AS tournamentGender,
               t.format AS tournamentFormat,
               t.status AS tournamentStatus,
               COUNT(ep.participantId) AS participantCount
        FROM events e
        JOIN users u ON u.userId = e.creatorId
        LEFT JOIN tournaments t ON t.eventId = e.eventId
        LEFT JOIN eventparticipants ep ON ep.eventId = e.eventId AND ep.status = 'confirmed'
        WHERE 1=1
    `;
    const params = [];

    if (typeFilter) {
        query += ' AND e.eventType = ?';
        params.push(typeFilter);
    }

    query += `
        GROUP BY e.eventId
        ORDER BY 
            CASE WHEN e.status = 'cancelled' THEN 1 ELSE 0 END,
            e.eventDate ASC,
            e.eventTime ASC
    `;

    const [rows] = await pool.query(query, params);
    
    // Для турниров заменяем participantCount на количество команд
    const tournamentEventIds = rows
        .filter(r => r.eventType === 'tournament')
        .map(r => r.eventId);
    
    if (tournamentEventIds.length > 0) {
        const [teamCounts] = await pool.query(`
            SELECT eventId, COUNT(*) as teamCount
            FROM teams
            WHERE eventId IN (?)
            GROUP BY eventId
        `, [tournamentEventIds]);
        
        const teamCountMap = {};
        teamCounts.forEach(tc => {
            teamCountMap[tc.eventId] = tc.teamCount;
        });
        
        rows.forEach(row => {
            if (row.eventType === 'tournament') {
                row.participantCount = teamCountMap[row.eventId] || 0;
            }
        });
    }
    
    return rows;
}

/**
 * Получение события по ID с полными данными
 * Включает информацию о турнире и количество участников
 */
export async function getEventById(eventId) {
    const [rows] = await pool.query(
        `SELECT e.*,
                u.name AS creatorName,
                u.surname AS creatorSurname,
                t.gender AS tournamentGender,
                t.format AS tournamentFormat,
                t.status AS tournamentStatus,
                t.groupCount,
                t.advanceCount,
                t.teamPlacement,
                COUNT(ep.participantId) AS participantCount
         FROM events e
         JOIN users u ON u.userId = e.creatorId
         LEFT JOIN tournaments t ON t.eventId = e.eventId
         LEFT JOIN eventparticipants ep ON ep.eventId = e.eventId AND ep.status = 'confirmed'
         WHERE e.eventId = ?
         GROUP BY e.eventId`,
        [eventId]
    );
    return rows[0] || null;
}

/**
 * Обновление события и связанных турнирных данных
 */
export async function updateEvent(eventId, data) {
    const {
        status, eventDate, eventTime, duration, format, level,
        maxPlayers, location, description,
        tournamentGender, tournamentFormat
    } = data;

    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        await connection.query(
            `UPDATE events SET
                status=?, eventDate=?, eventTime=?, duration=?,
                format=?, level=?, maxPlayers=?, location=?,
                description=?, updatedAt=NOW()
             WHERE eventId=?`,
            [status, eventDate, eventTime, duration, format, level,
             maxPlayers, location, description || null, eventId]
        );

        // Обновление турнирных данных при наличии
        if (tournamentGender || tournamentFormat) {
            await connection.query(
                `UPDATE tournaments SET
                    gender=?, format=?
                 WHERE eventId=?`,
                [tournamentGender || 'Мужской', tournamentFormat || '', eventId]
            );
        }

        await connection.commit();
        return { success: true };
    } catch (error) {
        await connection.rollback();
        console.error('Error updating event:', error);
        return { success: false, message: 'Error updating event' };
    } finally {
        connection.release();
    }
}