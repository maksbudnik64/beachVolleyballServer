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
    
    const safeLevel = (level && level !== 'Любой') ? level : 'Любой';
    const safeTournamentGender = (tournamentGender && tournamentGender !== 'Любой') ? tournamentGender : 'Любой';

    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        const [eventResult] = await connection.query(
            `INSERT INTO events 
            (creatorId, eventType, title, eventDate, eventTime, duration, format, level, maxPlayers, location, description, accessType)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [creatorId, eventType, title, eventDate, eventTime, safeDuration, format, safeLevel, safeMaxPlayers, location, safeDescription, accessType || 'open']
        );

        const eventId = eventResult.insertId;

        if (eventType === 'tournament') {
            await connection.query(
                `INSERT INTO tournaments (eventId, gender, format, status) VALUES (?, ?, ?, 'registration')`,
                [eventId, safeTournamentGender, tournamentFormat || 'Групповой этап + плей-офф']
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
                : 'Организатор';

            const eventDateFormatted = new Date(eventDate).toLocaleDateString('ru-RU', {
                day: 'numeric', month: 'long'
            });
            const eventDateTime = `${eventDateFormatted} в ${eventTime.slice(0, 5)}`;
            
            await sendNotificationToAll({
                title: `🏐 Новое событие: ${title}`,
                body: `${creatorName} создал(а) "${title}" — ${eventDateTime}`,
                url: `/events.html`,
                eventId: eventId
            });
            
            console.log(`✅ Уведомления отправлены для события ${eventId} (${title})`);
        } catch (pushError) {
            console.error('❌ Ошибка отправки уведомлений:', pushError);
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
 */
export async function getEvents(typeFilter = null) {
    let query = `
        SELECT e.*,
               u.name AS creatorName,
               u.surname AS creatorSurname,
               t.gender AS tournamentGender,
               t.format AS tournamentFormat,
               t.status AS tournamentStatus,
               0 AS participantCount
        FROM events e
        JOIN users u ON u.userId = e.creatorId
        LEFT JOIN tournaments t ON t.eventId = e.eventId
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
    
    const allEventIds = rows.map(r => r.eventId);
    
    // Считаем участников для обычных событий
    const normalEventIds = rows
        .filter(r => r.eventType !== 'tournament')
        .map(r => r.eventId);
    
    if (normalEventIds.length > 0) {
        const [participantCounts] = await pool.query(`
            SELECT eventId, COUNT(*) as count
            FROM eventparticipants
            WHERE eventId IN (?)
            AND status = 'confirmed'
            GROUP BY eventId
        `, [normalEventIds]);
        
        const countMap = {};
        participantCounts.forEach(pc => {
            countMap[pc.eventId] = pc.count;
        });
        
        rows.forEach(row => {
            if (row.eventType !== 'tournament') {
                row.participantCount = countMap[row.eventId] || 0;
            }
        });
    }
    
    // Считаем команды для турниров (только подтвержденные)
    const tournamentEventIds = rows
        .filter(r => r.eventType === 'tournament')
        .map(r => r.eventId);
    
    if (tournamentEventIds.length > 0) {
        const [teamCounts] = await pool.query(`
            SELECT tm.eventId, COUNT(DISTINCT tm.teamId) as teamCount
            FROM teams tm
            JOIN teamplayers tp ON tp.teamId = tm.teamId
            JOIN eventparticipants ep ON ep.userId = tp.userId AND ep.eventId = tm.eventId
            WHERE tm.eventId IN (?)
            AND ep.status = 'confirmed'
            GROUP BY tm.eventId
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
                CASE 
                    WHEN e.eventType = 'tournament' THEN (
                        SELECT COUNT(DISTINCT tm.teamId) 
                        FROM teams tm
                        JOIN teamplayers tp ON tp.teamId = tm.teamId
                        JOIN eventparticipants ep ON ep.userId = tp.userId AND ep.eventId = tm.eventId
                        WHERE tm.eventId = e.eventId
                        AND ep.status = 'confirmed'
                    )
                    ELSE (
                        SELECT COUNT(*) 
                        FROM eventparticipants 
                        WHERE eventId = e.eventId 
                        AND status = 'confirmed'
                    )
                END AS participantCount
         FROM events e
         JOIN users u ON u.userId = e.creatorId
         LEFT JOIN tournaments t ON t.eventId = e.eventId
         WHERE e.eventId = ?
         GROUP BY e.eventId`,
        [eventId]
    );
    return rows[0] || null;
}

/**
 * Обновление события и связанных турнирных данных
 * Отправляет уведомления при изменении статуса
 */
export async function updateEvent(eventId, data) {
    const {
        status, eventDate, eventTime, duration, format, level,
        maxPlayers, location, description,
        tournamentGender, tournamentFormat
    } = data;

    const safeLevel = (level && level !== 'Любой') ? level : 'Любой';
    const safeTournamentGender = (tournamentGender && tournamentGender !== 'Любой') ? tournamentGender : 'Любой';

    // Получаем старый статус до обновления
    const [oldEvent] = await pool.query(
        'SELECT status, title, eventDate, eventTime FROM events WHERE eventId = ?',
        [eventId]
    );
    const oldStatus = oldEvent[0]?.status;
    const eventTitle = oldEvent[0]?.title;

    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        await connection.query(
            `UPDATE events SET
                status=?, eventDate=?, eventTime=?, duration=?,
                format=?, level=?, maxPlayers=?, location=?,
                description=?, updatedAt=NOW()
             WHERE eventId=?`,
            [status, eventDate, eventTime, duration, format, safeLevel,
             maxPlayers, location, description || null, eventId]
        );

        if (tournamentGender || tournamentFormat) {
            await connection.query(
                `UPDATE tournaments SET
                    gender=?, format=?
                 WHERE eventId=?`,
                [safeTournamentGender, tournamentFormat || '', eventId]
            );
        }

        await connection.commit();

        // Уведомления при изменении статуса
        if (status !== oldStatus) {
            try {
                if (status === 'cancelled') {
                    // Событие отменено
                    const eventDateFormatted = eventDate 
                        ? new Date(eventDate).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })
                        : '';
                    
                    await sendNotificationToAll({
                        title: '❌ Событие отменено',
                        body: `"${eventTitle}" отменено организатором${eventDateFormatted ? ` (${eventDateFormatted})` : ''}`,
                        url: `/events.html`,
                        eventId: eventId
                    });
                } else if (status === 'confirmed' && oldStatus === 'pending') {
                    // Событие подтверждено
                    const eventDateFormatted = eventDate 
                        ? new Date(eventDate).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })
                        : '';
                    const timeStr = eventTime ? eventTime.slice(0, 5) : '';
                    
                    await sendNotificationToAll({
                        title: '✅ Событие подтверждено!',
                        body: `"${eventTitle}" состоится ${eventDateFormatted}${timeStr ? ` в ${timeStr}` : ''}`,
                        url: `/events.html`,
                        eventId: eventId
                    });
                }
            } catch (pushError) {
                console.error('Ошибка отправки уведомлений об изменении статуса:', pushError);
            }
        }

        return { success: true };
    } catch (error) {
        await connection.rollback();
        console.error('Error updating event:', error);
        return { success: false, message: 'Error updating event' };
    } finally {
        connection.release();
    }
}