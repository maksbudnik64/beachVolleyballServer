import pool from './pool.js';
import { 
    getSubscribersForEvent, 
    sendNotificationsToUsers, 
    getEventOrganizer,
    sendNotificationToAll,
    sendPushNotification
} from './pushService.js';

// ==================== Сервис управления участниками ====================

// -------------------- Вспомогательные функции --------------------

/**
 * Продвижение игроков из листа ожидания при освобождении мест
 */
async function promoteFromWaitlist(eventId) {
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        const [[event]] = await connection.query(
            'SELECT maxPlayers FROM events WHERE eventId = ?', 
            [eventId]
        );
        if (!event) return;

        const [[{ cnt }]] = await connection.query(
            `SELECT COUNT(*) as cnt FROM eventparticipants 
             WHERE eventId = ? AND status = 'confirmed'`,
            [eventId]
        );

        if (cnt >= event.maxPlayers) return;

        // Поиск первого в очереди индивидуального участника
        const [waitlisted] = await connection.query(
            `SELECT userId FROM eventparticipants 
             WHERE eventId = ? AND status = 'waitlist' 
             ORDER BY joinedAt ASC LIMIT 1`,
            [eventId]
        );

        if (waitlisted.length > 0) {
            await connection.query(
                `UPDATE eventparticipants SET status = 'confirmed' 
                 WHERE eventId = ? AND userId = ?`,
                [eventId, waitlisted[0].userId]
            );
            await connection.commit();
            return;
        }

        // Поиск первой команды в листе ожидания
        const [waitlistedTeams] = await connection.query(
            `SELECT DISTINCT t.teamId FROM teams t
             JOIN teamplayers tp ON tp.teamId = t.teamId
             JOIN eventparticipants ep ON ep.userId = tp.userId AND ep.eventId = t.eventId
             WHERE t.eventId = ? AND ep.status = 'waitlist'
             ORDER BY t.createdAt ASC LIMIT 1`,
            [eventId]
        );

        if (waitlistedTeams.length > 0) {
            const teamId = waitlistedTeams[0].teamId;
            await connection.query(
                `UPDATE eventparticipants ep
                 JOIN teamplayers tp ON tp.userId = ep.userId AND tp.teamId = ?
                 SET ep.status = 'confirmed'
                 WHERE ep.eventId = ? AND ep.status = 'waitlist'`,
                [teamId, eventId]
            );
        }

        await connection.commit();
    } catch (error) {
        await connection.rollback();
        console.error('Error promoting from waitlist:', error);
    } finally {
        connection.release();
    }
}

/**
 * Получение названия команды по teamId
 */
async function getTeamName(teamId) {
    const [rows] = await pool.query(
        `SELECT u.name, u.surname 
         FROM teamplayers tp 
         JOIN users u ON u.userId = tp.userId 
         WHERE tp.teamId = ?`,
        [teamId]
    );
    return rows.map(p => p.surname).join(' · ') || `Команда #${teamId}`;
}

/**
 * Получение userId всех участников команды
 */
async function getTeamMemberIds(teamId) {
    const [rows] = await pool.query(
        'SELECT userId FROM teamplayers WHERE teamId = ?',
        [teamId]
    );
    return rows.map(r => r.userId);
}

// -------------------- Участники --------------------

/**
 * Получение статусов пользователя для списка событий
 */
export async function getUserStatuses(userId, eventIds) {
    if (!eventIds || eventIds.length === 0) return [];
    const placeholders = eventIds.map(() => '?').join(',');
    const [rows] = await pool.query(
        `SELECT eventId, status FROM eventparticipants 
         WHERE userId = ? AND eventId IN (${placeholders})`,
        [userId, ...eventIds]
    );
    return rows;
}

/**
 * Получение всех участников события с их статусами
 */
export async function getAllEventParticipants(eventId) {
    const [rows] = await pool.query(
        `SELECT ep.status, u.userId, u.name, u.surname
         FROM eventparticipants ep
         JOIN users u ON u.userId = ep.userId
         WHERE ep.eventId = ?
         ORDER BY FIELD(ep.status, 'confirmed', 'maybe', 'declined', 'waitlist', 'blocked'), u.name`,
        [eventId]
    );
    return rows;
}

/**
 * Получение только подтвержденных участников события
 */
export async function getEventParticipants(eventId) {
    const [rows] = await pool.query(
        `SELECT u.userId, u.name, u.surname
         FROM eventparticipants ep
         JOIN users u ON u.userId = ep.userId
         WHERE ep.eventId = ? AND ep.status = 'confirmed'
         ORDER BY u.name`,
        [eventId]
    );
    return rows;
}

/**
 * Обновление статуса участия пользователя в событии
 * При подтверждении отправляет уведомления другим участникам
 */
export async function upsertParticipation(eventId, userId, status) {
    // Удаление участия
    if (status === 'none') {
        await pool.query(
            'DELETE FROM eventparticipants WHERE eventId = ? AND userId = ?', 
            [eventId, userId]
        );
        await promoteFromWaitlist(eventId);
        return { success: true };
    }

    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        // Проверка свободных мест при подтверждении
        if (status === 'confirmed') {
            const [[event]] = await connection.query(
                'SELECT maxPlayers, title FROM events WHERE eventId = ?', 
                [eventId]
            );
            if (!event) {
                await connection.rollback();
                return { success: false, message: 'Event not found' };
            }

            const [[{ cnt }]] = await connection.query(
                `SELECT COUNT(*) as cnt FROM eventparticipants 
                 WHERE eventId = ? AND status = 'confirmed' AND userId != ?`,
                [eventId, userId]
            );

            if (cnt >= event.maxPlayers) {
                await connection.rollback();
                return { success: false, message: 'All spots are taken' };
            }
        }

        const [[oldRecord]] = await connection.query(
            'SELECT status FROM eventparticipants WHERE eventId = ? AND userId = ?',
            [eventId, userId]
        );
        const oldStatus = oldRecord ? oldRecord.status : null;

        const [existing] = await connection.query(
            'SELECT * FROM eventparticipants WHERE eventId = ? AND userId = ?',
            [eventId, userId]
        );

        if (existing.length > 0) {
            await connection.query(
                'UPDATE eventparticipants SET status = ? WHERE eventId = ? AND userId = ?',
                [status, eventId, userId]
            );
        } else {
            await connection.query(
                'INSERT INTO eventparticipants (eventId, userId, status) VALUES (?, ?, ?)',
                [eventId, userId, status]
            );
        }

        await connection.commit();

        // Уведомления о новом участнике
        if (status === 'confirmed' && oldStatus !== 'confirmed') {
            try {
                const [eventInfo] = await pool.query(
                    'SELECT title, creatorId FROM events WHERE eventId = ?',
                    [eventId]
                );
                
                if (eventInfo.length > 0) {
                    const [userInfo] = await pool.query(
                        'SELECT name, surname FROM users WHERE userId = ?',
                        [userId]
                    );
                    const userName = userInfo[0] 
                        ? `${userInfo[0].name} ${userInfo[0].surname}`
                        : 'Пользователь';
                    
                    const subscribers = await getSubscribersForEvent(eventId);
                    const filteredSubscribers = subscribers.filter(s => s.userId !== userId);
                    
                    if (filteredSubscribers.length > 0) {
                        await sendNotificationsToUsers(filteredSubscribers, {
                            title: '👤 Новый участник!',
                            body: `${userName} записался(ась) на "${eventInfo[0].title}"`,
                            url: `/events.html`,
                            eventId: eventId
                        });
                    }
                }
            } catch (pushError) {
                console.error('Error sending new participant notifications:', pushError);
            }
        }

        if (oldStatus === 'confirmed' && status !== 'confirmed') {
            await promoteFromWaitlist(eventId);
        }

        return { success: true };
    } catch (error) {
        await connection.rollback();
        console.error('Error in upsertParticipation:', error);
        return { success: false, message: 'Error saving status' };
    } finally {
        connection.release();
    }
}

/**
 * Получение заявок на участие в событии
 */
export async function getApplications(eventId) {
    const [rows] = await pool.query(
        `SELECT ep.userId, u.name, u.surname, ep.status
         FROM eventparticipants ep
         JOIN users u ON u.userId = ep.userId
         WHERE ep.eventId = ? AND ep.status = 'application'`,
        [eventId]
    );
    return rows;
}

/**
 * Обновление статуса заявки (подтверждение/отклонение)
 * - При подтверждении: уведомляет команду о подтверждении, остальных участников о новой команде
 * - При отклонении: уведомляет только команду об отклонении
 */
export async function updateApplicationStatus(eventId, userId, organizerId, status) {
    const [rows] = await pool.query(
        'SELECT creatorId, title FROM events WHERE eventId = ?', 
        [eventId]
    );
    if (rows.length === 0) {
        return { success: false, message: 'Event not found' };
    }
    if (rows[0].creatorId !== organizerId) {
        return { success: false, message: 'Only the organizer can manage applications' };
    }

    const [result] = await pool.query(
        `UPDATE eventparticipants SET status = ? WHERE eventId = ? AND userId = ? AND status = 'application'`,
        [status, eventId, userId]
    );

    if (result.affectedRows === 0) {
        return { success: false, message: 'Application not found or already processed' };
    }

    const eventTitle = rows[0].title;

    try {
        if (status === 'confirmed') {
            // Найти команду пользователя
            const [teamRows] = await pool.query(
                `SELECT tp.teamId FROM teamplayers tp
                 JOIN teams t ON t.teamId = tp.teamId
                 WHERE t.eventId = ? AND tp.userId = ?`,
                [eventId, userId]
            );

            if (teamRows.length > 0) {
                const teamId = teamRows[0].teamId;
                const teamMemberIds = await getTeamMemberIds(teamId);
                const teamName = await getTeamName(teamId);

                // Уведомление команде о подтверждении заявки
                const [teamMembers] = await pool.query(
                    `SELECT userId, pushSubscription, notificationsEnabled, name, surname 
                     FROM users WHERE userId IN (?)`,
                    [teamMemberIds]
                );

                for (const member of teamMembers) {
                    if (member.pushSubscription && member.notificationsEnabled) {
                        await sendPushNotification(member.pushSubscription, {
                            title: '✅ Заявка принята!',
                            body: `Ваша заявка на участие в "${eventTitle}" подтверждена`,
                            url: `/activeTournament.html?id=${eventId}`,
                            eventId: eventId
                        });
                    }
                }

                // Уведомление остальным участникам о новой команде
                const subscribers = await getSubscribersForEvent(eventId);
                const filteredSubscribers = subscribers.filter(s => 
                    !teamMemberIds.includes(s.userId) && s.userId !== organizerId
                );

                if (filteredSubscribers.length > 0) {
                    await sendNotificationsToUsers(filteredSubscribers, {
                        title: '🏐 Новая команда!',
                        body: `Команда "${teamName}" присоединилась к "${eventTitle}"`,
                        url: `/activeTournament.html?id=${eventId}`,
                        eventId: eventId
                    });
                }
            } else {
                // Индивидуальная заявка
                const [userInfo] = await pool.query(
                    'SELECT name, surname, pushSubscription, notificationsEnabled FROM users WHERE userId = ?',
                    [userId]
                );

                if (userInfo[0] && userInfo[0].pushSubscription && userInfo[0].notificationsEnabled) {
                    await sendPushNotification(userInfo[0].pushSubscription, {
                        title: '✅ Заявка принята!',
                        body: `Ваша заявка на "${eventTitle}" подтверждена`,
                        url: `/events.html`,
                        eventId: eventId
                    });
                }

                // Уведомление остальным о новом участнике
                const userName = userInfo[0] ? `${userInfo[0].name} ${userInfo[0].surname}` : 'Пользователь';
                const subscribers = await getSubscribersForEvent(eventId);
                const filteredSubscribers = subscribers.filter(s => 
                    s.userId !== userId && s.userId !== organizerId
                );

                if (filteredSubscribers.length > 0) {
                    await sendNotificationsToUsers(filteredSubscribers, {
                        title: '👤 Новый участник!',
                        body: `${userName} присоединился(ась) к "${eventTitle}"`,
                        url: `/events.html`,
                        eventId: eventId
                    });
                }
            }
        } else if (status === 'declined') {
            // Отклонение заявки — уведомляем только команду/пользователя
            const [teamRows] = await pool.query(
                `SELECT tp.teamId FROM teamplayers tp
                 JOIN teams t ON t.teamId = tp.teamId
                 WHERE t.eventId = ? AND tp.userId = ?`,
                [eventId, userId]
            );

            if (teamRows.length > 0) {
                const teamId = teamRows[0].teamId;
                const teamMemberIds = await getTeamMemberIds(teamId);

                const [teamMembers] = await pool.query(
                    `SELECT userId, pushSubscription, notificationsEnabled 
                     FROM users WHERE userId IN (?)`,
                    [teamMemberIds]
                );

                for (const member of teamMembers) {
                    if (member.pushSubscription && member.notificationsEnabled) {
                        await sendPushNotification(member.pushSubscription, {
                            title: '❌ Заявка отклонена',
                            body: `Ваша заявка на "${eventTitle}" отклонена организатором`,
                            url: `/events.html`,
                            eventId: eventId
                        });
                    }
                }
            } else {
                const [userInfo] = await pool.query(
                    'SELECT pushSubscription, notificationsEnabled FROM users WHERE userId = ?',
                    [userId]
                );

                if (userInfo[0] && userInfo[0].pushSubscription && userInfo[0].notificationsEnabled) {
                    await sendPushNotification(userInfo[0].pushSubscription, {
                        title: '❌ Заявка отклонена',
                        body: `Ваша заявка на "${eventTitle}" отклонена организатором`,
                        url: `/events.html`,
                        eventId: eventId
                    });
                }
            }
        }
    } catch (pushError) {
        console.error('Error sending application status notifications:', pushError);
    }

    return { success: true };
}

// -------------------- Команды --------------------

/**
 * Регистрация команды в турнире с проверкой гендерных ограничений
 * - Если заявка (application): уведомляет только создателя события
 * - Если подтверждена (confirmed): уведомляет всех подписчиков
 */
export async function registerTeam(eventId, userId, partners, initialStatus = 'confirmed') {
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        // Получение типа турнира и accessType для гендерной проверки
        const [eventRows] = await connection.query(
            `SELECT e.accessType, e.title, e.creatorId, t.gender 
             FROM events e
             LEFT JOIN tournaments t ON t.eventId = e.eventId
             WHERE e.eventId = ?`,
            [eventId]
        );
        
        if (eventRows.length === 0) {
            await connection.rollback();
            return { success: false, message: 'Tournament not found' };
        }
        
        const event = eventRows[0];
        const tournamentGender = event.gender;
        const accessType = event.accessType;

        // Проверка пола участников
        const allMemberIds = [userId, ...partners];
        const [members] = await connection.query(
            `SELECT userId, gender FROM users WHERE userId IN (?)`,
            [allMemberIds]
        );
        
        const genderMap = {};
        members.forEach(m => { genderMap[m.userId] = m.gender; });
        
        if (members.length !== allMemberIds.length) {
            await connection.rollback();
            return { success: false, message: 'One of the players not found' };
        }
        
        const genders = allMemberIds.map(id => genderMap[id]);
        const males = genders.filter(g => g === 'male').length;
        const females = genders.filter(g => g === 'female').length;
        
        // Гендерные проверки (только если пол турнира указан и не "Любой")
        if (tournamentGender && tournamentGender !== 'Любой') {
            if (tournamentGender === 'Мужской' && females > 0) {
                await connection.rollback();
                return { success: false, message: 'Only men can participate in men\'s tournament' };
            }
            
            if (tournamentGender === 'Женский' && males > 0) {
                await connection.rollback();
                return { success: false, message: 'Only women can participate in women\'s tournament' };
            }
            
            if (tournamentGender === 'Миксты') {
                if (males < 1) {
                    await connection.rollback();
                    return { success: false, message: 'Mixed tournament requires at least one man' };
                }
                if (females < 1) {
                    await connection.rollback();
                    return { success: false, message: 'Mixed tournament requires at least one woman' };
                }
            }
        }

        // Проверка на уже зарегистрированных участников
        const [existing] = await connection.query(
            'SELECT userId FROM eventparticipants WHERE eventId = ? AND userId = ?',
            [eventId, userId]
        );
        if (existing.length > 0) {
            await connection.rollback();
            return { success: false, message: 'You are already registered for this tournament' };
        }

        for (const partnerId of partners) {
            const [partnerExisting] = await connection.query(
                'SELECT userId FROM eventparticipants WHERE eventId = ? AND userId = ?',
                [eventId, partnerId]
            );
            if (partnerExisting.length > 0) {
                await connection.rollback();
                return { success: false, message: 'Player is already registered for this tournament' };
            }
        }

        // Создание команды
        const [teamResult] = await connection.query(
            'INSERT INTO teams (eventId) VALUES (?)',
            [eventId]
        );
        const teamId = teamResult.insertId;

        for (const memberId of allMemberIds) {
            await connection.query(
                'INSERT INTO teamplayers (teamId, userId) VALUES (?, ?)',
                [teamId, memberId]
            );
        }

        for (const memberId of allMemberIds) {
            await connection.query(
                'INSERT INTO eventparticipants (eventId, userId, status) VALUES (?, ?, ?)',
                [eventId, memberId, initialStatus]
            );
        }

        await connection.commit();

        // Уведомления
        try {
            const [membersInfo] = await pool.query(
                `SELECT name, surname, userId FROM users WHERE userId IN (?)`,
                [allMemberIds]
            );
            const memberNames = membersInfo.map(m => m.surname).join(' · ');
            const memberIds = membersInfo.map(m => m.userId);

            if (initialStatus === 'application') {
                // Заявка — уведомляем только создателя события
                const organizer = await getEventOrganizer(eventId);
                
                if (organizer && organizer.pushSubscription && organizer.notificationsEnabled) {
                    await sendPushNotification(organizer.pushSubscription, {
                        title: '📋 Новая заявка на турнир',
                        body: `Команда "${memberNames}" подала заявку на "${event.title}"`,
                        url: `/activeTournament.html?id=${eventId}`,
                        eventId: eventId
                    });
                }
            } else {
                // Подтвержденная регистрация — уведомляем всех подписчиков
                const subscribers = await getSubscribersForEvent(eventId);
                const filteredSubscribers = subscribers.filter(s => 
                    !memberIds.includes(s.userId)
                );
                
                if (filteredSubscribers.length > 0) {
                    await sendNotificationsToUsers(filteredSubscribers, {
                        title: '🏐 Новая команда!',
                        body: `Команда "${memberNames}" зарегистрировалась на "${event.title}"`,
                        url: `/activeTournament.html?id=${eventId}`,
                        eventId: eventId
                    });
                }
            }
        } catch (pushError) {
            console.error('Error sending team registration notifications:', pushError);
        }

        return { success: true, message: 'Team registered successfully' };
    } catch (error) {
        await connection.rollback();
        console.error('Error registering team:', error);
        return { success: false, message: 'Error registering team' };
    } finally {
        connection.release();
    }
}

/**
 * Получение всех команд события с их игроками
 */
export async function getEventTeams(eventId) {
    const connection = await pool.getConnection();
    try {
        const [teams] = await connection.query(
            `SELECT t.teamId, t.eventId, t.groupName, t.points FROM teams t WHERE t.eventId = ?`,
            [eventId]
        );
        if (teams.length === 0) return [];

        const result = [];
        for (const team of teams) {
            const [players] = await connection.query(
                `SELECT u.userId, u.name, u.surname, ep.status
                 FROM teamplayers tp
                 JOIN users u ON u.userId = tp.userId
                 LEFT JOIN eventparticipants ep ON ep.eventId = ? AND ep.userId = u.userId
                 WHERE tp.teamId = ?`,
                [eventId, team.teamId]
            );

            const teamStatus = players.length > 0 ? players[0].status : null;

            result.push({
                teamId: team.teamId,
                groupName: team.groupName || null,
                points: team.points || 0,
                status: teamStatus,
                players: players.map(p => ({
                    userId: p.userId,
                    name: p.name,
                    surname: p.surname,
                    status: p.status
                }))
            });
        }
        return result;
    } finally {
        connection.release();
    }
}

/**
 * Обновление статуса команды
 * - При блокировке: уведомляет участников команды
 */
export async function updateTeamStatus(eventId, teamId, status) {
    await pool.query(
        `UPDATE eventparticipants ep
         JOIN teamplayers tp ON tp.userId = ep.userId AND tp.teamId = ?
         SET ep.status = ?
         WHERE ep.eventId = ? AND tp.teamId = ?`,
        [teamId, status, eventId, teamId]
    );

    // Уведомления при блокировке команды
    if (status === 'blocked') {
        try {
            const [eventInfo] = await pool.query(
                'SELECT title FROM events WHERE eventId = ?',
                [eventId]
            );
            const eventTitle = eventInfo[0]?.title || 'турнире';

            const teamMemberIds = await getTeamMemberIds(teamId);
            const [teamMembers] = await pool.query(
                `SELECT userId, pushSubscription, notificationsEnabled 
                 FROM users WHERE userId IN (?)`,
                [teamMemberIds]
            );

            for (const member of teamMembers) {
                if (member.pushSubscription && member.notificationsEnabled) {
                    await sendPushNotification(member.pushSubscription, {
                        title: '🚫 Команда заблокирована',
                        body: `Ваша команда заблокирована в "${eventTitle}"`,
                        url: `/activeTournament.html?id=${eventId}`,
                        eventId: eventId
                    });
                }
            }
        } catch (pushError) {
            console.error('Error sending team block notifications:', pushError);
        }
    }
}

/**
 * Полное удаление команды и всех ее участников
 */
export async function removeWholeTeam(eventId, userId) {
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        const [teamRows] = await connection.query(
            `SELECT tp.teamId FROM teamplayers tp
             JOIN teams t ON t.teamId = tp.teamId
             WHERE t.eventId = ? AND tp.userId = ?`,
            [eventId, userId]
        );

        if (teamRows.length === 0) {
            await connection.query(
                'DELETE FROM eventparticipants WHERE eventId = ? AND userId = ?', 
                [eventId, userId]
            );
        } else {
            const teamId = teamRows[0].teamId;
            await connection.query(
                `DELETE ep FROM eventparticipants ep
                 JOIN teamplayers tp ON tp.userId = ep.userId AND tp.teamId = ?
                 WHERE ep.eventId = ?`,
                [teamId, eventId]
            );
            await connection.query('DELETE FROM teamplayers WHERE teamId = ?', [teamId]);
            await connection.query('DELETE FROM teams WHERE teamId = ?', [teamId]);
        }

        await connection.commit();
        return { success: true };
    } catch (error) {
        await connection.rollback();
        console.error('Error removing team:', error);
        return { success: false, message: 'Error removing team' };
    } finally {
        connection.release();
    }
}