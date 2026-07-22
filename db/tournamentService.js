import pool from './pool.js';

// ==================== Сервис управления турнирами ====================

/**
 * Активация турнира (запуск группового этапа или плей-офф)
 * Поддерживает форматы: групповой этап, плей-офф, король корта
 */
export async function activateTournament(eventId, data) {
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        // Проверка текущего статуса турнира
        const [tournamentCheck] = await connection.query(
            'SELECT status FROM tournaments WHERE eventId = ?',
            [eventId]
        );
        
        if (tournamentCheck.length > 0) {
            const status = tournamentCheck[0].status;
            if (status === 'groupStage' || status === 'playoff') {
                await connection.rollback();
                return { success: false, message: 'Tournament is already running!' };
            }
            if (status === 'finished') {
                await connection.rollback();
                return { success: false, message: 'Tournament is already finished!' };
            }
        }

        const { format, groupCount, advanceCount, teamPlacement, groups, bracket } = data;

        // Определение статуса турнира по формату
        let tournamentStatus;
        if (format === 'playoff' || format === 'Олимпийская система (на вылет)') {
            tournamentStatus = 'playoff';
        } else if (format === 'king' || format === 'Король корта (каждый с каждым)') {
            tournamentStatus = 'groupStage';
        } else {
            tournamentStatus = 'groupStage';
        }

        // Обновление статуса события
        await connection.query(
            'UPDATE events SET status = ? WHERE eventId = ?',
            ['confirmed', eventId]
        );

        // Обновление настроек турнира
        await connection.query(
            `UPDATE tournaments SET 
                status = ?, 
                format = ?, 
                groupCount = ?, 
                advanceCount = ?,
                teamPlacement = ?
             WHERE eventId = ?`,
            [tournamentStatus, format, groupCount || null, advanceCount || null, teamPlacement || 'auto', eventId]
        );

        // Удаление существующих матчей
        await connection.query('DELETE FROM matches WHERE eventId = ?', [eventId]);

        // ===== Формат "Король корта" (каждый с каждым) =====
        if (format === 'king' || format === 'Король корта (каждый с каждым)') {
            const [teams] = await connection.query(
                'SELECT teamId FROM teams WHERE eventId = ?',
                [eventId]
            );
            
            if (teams.length < 2) {
                await connection.rollback();
                return { success: false, message: 'Minimum 2 teams required for tournament' };
            }

            const teamIds = teams.map(t => t.teamId);
            let matchIndex = 1;
            
            // Создание матчей по круговой системе
            for (let i = 0; i < teamIds.length; i++) {
                for (let j = i + 1; j < teamIds.length; j++) {
                    await connection.query(
                        `INSERT INTO matches 
                         (eventId, stageLevel, matchIndex, team1Id, team2Id, setsTeam1, setsTeam2)
                         VALUES (?, 0, ?, ?, ?, 0, 0)`,
                        [eventId, matchIndex++, teamIds[i], teamIds[j]]
                    );
                }
            }
        }

        // ===== Формат "Групповой этап + плей-офф" =====
        if (format === 'group' || format === 'Групповой этап + плей-офф') {
            if (groups) {
                // Сброс групп
                await connection.query(
                    'UPDATE teams SET groupName = NULL WHERE eventId = ?',
                    [eventId]
                );
                
                // Назначение команд в группы
                for (const [groupLetter, teamIds] of Object.entries(groups)) {
                    for (const teamId of teamIds) {
                        if (!teamId) continue;
                        await connection.query(
                            'UPDATE teams SET groupName = ? WHERE teamId = ? AND eventId = ?',
                            [groupLetter, teamId, eventId]
                        );
                    }
                }
                
                // Создание матчей внутри групп (каждый с каждым)
                let globalMatchIndex = 1;

                for (const [groupLetter, teamIds] of Object.entries(groups)) {
                    const [groupTeams] = await connection.query(
                        'SELECT teamId FROM teams WHERE eventId = ? AND groupName = ?',
                        [eventId, groupLetter]
                    );
                    
                    const teamIdList = groupTeams.map(t => t.teamId);
                    
                    for (let i = 0; i < teamIdList.length; i++) {
                        for (let j = i + 1; j < teamIdList.length; j++) {
                            await connection.query(
                                `INSERT INTO matches 
                                 (eventId, stageLevel, matchIndex, team1Id, team2Id, setsTeam1, setsTeam2)
                                 VALUES (?, 0, ?, ?, ?, 0, 0)`,
                                [eventId, globalMatchIndex++, teamIdList[i], teamIdList[j]]
                            );
                        }
                    }
                }
            }
        }

        // ===== Формат "Плей-офф" (олимпийская система) =====
        if (format === 'playoff' || format === 'Олимпийская система (на вылет)') {
            if (bracket && bracket.length > 0) {
                const maxStageLevel = Math.max(...bracket.map(m => m.stageLevel || 0));
                const insertedMatches = [];
                
                // Вставка всех матчей
                for (const match of bracket) {
                    const stageLevel = match.stageLevel || 1;
                    const matchIndex = match.matchIndex || 1;
                    const team1Id = match.team1Id || null;
                    const team2Id = match.team2Id || null;
                    const isBye1 = match.isBye1 || false;
                    const isBye2 = match.isBye2 || false;
                    const isBye = isBye1 || isBye2;
                    
                    // Для BYE-матчей первого раунда победитель определяется сразу
                    let winnerId = null;
                    if (isBye && stageLevel === 1) {
                        winnerId = team1Id || team2Id || null;
                    }
                    
                    const [result] = await connection.query(
                        `INSERT INTO matches 
                         (eventId, stageLevel, matchIndex, team1Id, team2Id, setsTeam1, setsTeam2, winnerId, isBye)
                         VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?)`,
                        [eventId, stageLevel, matchIndex, team1Id, team2Id, winnerId, isBye]
                    );
                    
                    insertedMatches.push({
                        matchId: result.insertId,
                        stageLevel,
                        matchIndex,
                        team1Id,
                        team2Id,
                        isBye,
                        winnerId,
                        isThirdPlace: match.isThirdPlace || false
                    });
                }
                
                // Обновление ссылок на следующий матч
                for (const match of insertedMatches) {
                    if (match.isThirdPlace) continue;
                    if (match.stageLevel < maxStageLevel) {
                        const parentMatchIndex = Math.ceil(match.matchIndex / 2);
                        const nextStageLevel = match.stageLevel + 1;
                        
                        const [nextMatch] = await connection.query(
                            'SELECT matchId FROM matches WHERE eventId = ? AND stageLevel = ? AND matchIndex = ?',
                            [eventId, nextStageLevel, parentMatchIndex]
                        );
                        if (nextMatch.length > 0) {
                            await connection.query(
                                'UPDATE matches SET nextMatchId = ? WHERE matchId = ?',
                                [nextMatch[0].matchId, match.matchId]
                            );
                        }
                    }
                }
                
                // Продвижение победителей BYE-матчей в следующий раунд
                for (const match of insertedMatches) {
                    if (match.isBye && match.stageLevel === 1 && match.winnerId) {
                        const parentMatchIndex = Math.ceil(match.matchIndex / 2);
                        const nextStageLevel = 2;
                        
                        const [nextMatch] = await connection.query(
                            'SELECT matchId, team1Id, team2Id FROM matches WHERE eventId = ? AND stageLevel = ? AND matchIndex = ?',
                            [eventId, nextStageLevel, parentMatchIndex]
                        );
                        
                        if (nextMatch.length > 0) {
                            const nm = nextMatch[0];
                            if (!nm.team1Id) {
                                await connection.query(
                                    'UPDATE matches SET team1Id = ? WHERE matchId = ?',
                                    [match.winnerId, nm.matchId]
                                );
                            } else if (!nm.team2Id) {
                                await connection.query(
                                    'UPDATE matches SET team2Id = ? WHERE matchId = ?',
                                    [match.winnerId, nm.matchId]
                                );
                            }
                        }
                    }
                }
            }
        }

        await connection.commit();
        return { success: true, message: 'Tournament started successfully' };
    } catch (error) {
        await connection.rollback();
        console.error('Error activating tournament:', error);
        return { success: false, message: 'Error activating tournament: ' + error.message };
    } finally {
        connection.release();
    }
}

/**
 * Полное удаление турнира со всеми связанными данными
 */
export async function deleteTournament(eventId) {
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        // Удаление в правильном порядке (сначала зависимые записи)
        await connection.query('DELETE FROM matches WHERE eventId = ?', [eventId]);
        await connection.query(
            `DELETE tp FROM teamPlayers tp
             JOIN teams t ON t.teamId = tp.teamId
             WHERE t.eventId = ?`,
            [eventId]
        );
        await connection.query('DELETE FROM teams WHERE eventId = ?', [eventId]);
        await connection.query('DELETE FROM eventParticipants WHERE eventId = ?', [eventId]);
        await connection.query('DELETE FROM tournaments WHERE eventId = ?', [eventId]);
        await connection.query('DELETE FROM events WHERE eventId = ?', [eventId]);

        await connection.commit();
        return { success: true, message: 'Tournament deleted successfully' };
    } catch (error) {
        await connection.rollback();
        console.error('Error deleting tournament:', error);
        return { success: false, message: 'Error deleting tournament: ' + error.message };
    } finally {
        connection.release();
    }
}