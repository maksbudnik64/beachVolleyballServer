import pool from './pool.js';

// ==================== Вспомогательные функции ====================

/**
 * Вычисляет ближайшую степень двойки, большую или равную n
 */
function nextPowerOfTwo(n) {
    let p = 1;
    while (p < n) p <<= 1;
    return p;
}

/**
 * Возвращает название раунда по его уровню
 */
function getRoundName(stageLevel, totalRounds) {
    if (stageLevel === totalRounds) return 'Final';
    if (stageLevel === totalRounds - 1) return 'Semi-final';
    if (stageLevel === totalRounds - 2) return 'Quarter-final';
    if (stageLevel === totalRounds - 3) return '1/8 final';
    if (stageLevel === totalRounds - 4) return '1/16 final';
    if (stageLevel === totalRounds - 5) return '1/32 final';
    if (stageLevel === totalRounds - 6) return '1/64 final';
    if (stageLevel === totalRounds + 1) return 'Third place match';
    return `Round ${stageLevel}`;
}

/**
 * Получает максимальный уровень стадии для события
 */
async function getMaxStageLevel(eventId) {
    const [rows] = await pool.query(
        'SELECT MAX(stageLevel) as maxLevel FROM matches WHERE eventId = ?',
        [eventId]
    );
    return rows[0]?.maxLevel || 0;
}

// ==================== Получение данных ====================

/**
 * Получение полной турнирной сетки с данными игроков
 */
export async function getTournamentBracket(eventId) {
    const [rows] = await pool.query(
        `SELECT 
            m.*,
            t1.teamId as team1Id,
            t2.teamId as team2Id,
            m.team1Id as rawTeam1Id,
            m.team2Id as rawTeam2Id,
            nm.stageLevel as nextStageLevel,
            nm.matchIndex as nextMatchIndex
         FROM matches m
         LEFT JOIN teams t1 ON t1.teamId = m.team1Id
         LEFT JOIN teams t2 ON t2.teamId = m.team2Id
         LEFT JOIN matches nm ON nm.matchId = m.nextMatchId
         WHERE m.eventId = ?
         ORDER BY m.stageLevel, m.matchIndex`,
        [eventId]
    );
    
    const result = [];
    for (const row of rows) {
        let team1Players = [];
        let team2Players = [];
        
        if (row.team1Id) {
            const [players1] = await pool.query(
                `SELECT u.userId, u.name, u.surname 
                 FROM teamPlayers tp 
                 JOIN users u ON u.userId = tp.userId 
                 WHERE tp.teamId = ?`,
                [row.team1Id]
            );
            team1Players = players1;
        }
        
        if (row.team2Id) {
            const [players2] = await pool.query(
                `SELECT u.userId, u.name, u.surname 
                 FROM teamPlayers tp 
                 JOIN users u ON u.userId = tp.userId 
                 WHERE tp.teamId = ?`,
                [row.team2Id]
            );
            team2Players = players2;
        }
        
        result.push({
            ...row,
            team1Players: team1Players,
            team2Players: team2Players,
            team1Id: row.team1Id || row.rawTeam1Id,
            team2Id: row.team2Id || row.rawTeam2Id
        });
    }
    
    return result;
}

/**
 * Получение всех матчей события, сгруппированных по раундам
 */
export async function getMatchesByEvent(eventId) {
    const matches = await getTournamentBracket(eventId);
    
    const filtered = matches.filter(m => m.eventId === parseInt(eventId));
    
    const grouped = {};
    const totalMatches = filtered.length;
    
    if (totalMatches === 0) {
        return {
            totalRounds: 0,
            totalMatches: 0,
            rounds: {},
            matches: []
        };
    }
    
    const maxStageLevel = Math.max(...filtered.map(m => m.stageLevel || 0));
    const totalRounds = maxStageLevel;
    
    filtered.forEach(match => {
        const level = match.stageLevel || 0;
        const roundName = getRoundName(level, totalRounds);
        if (!grouped[roundName]) {
            grouped[roundName] = [];
        }
        grouped[roundName].push(match);
    });
    
    return {
        totalRounds,
        totalMatches: filtered.length,
        rounds: grouped,
        matches: filtered
    };
}

// ==================== Обновление матча ====================

/**
 * Обновление данных матча с автоматическим продвижением победителя
 * При указании победителя автоматически заполняет следующий матч
 */
export async function updateMatch(matchId, data, creatorId) {
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        const [matchRows] = await connection.query(
            `SELECT m.*, e.creatorId, e.eventId
             FROM matches m
             JOIN events e ON e.eventId = m.eventId
             WHERE m.matchId = ?`,
            [matchId]
        );
        if (matchRows.length === 0) {
            await connection.rollback();
            return { success: false, message: 'Match not found' };
        }
        if (matchRows[0].creatorId !== creatorId) {
            await connection.rollback();
            return { success: false, message: 'Only the organizer can update matches' };
        }

        const match = matchRows[0];
        const updates = [];
        const values = [];

        // Валидация и обновление команды 1
        if (data.team1Id !== undefined) {
            if (data.team1Id !== null) {
                const [team1Rows] = await connection.query(
                    'SELECT teamId FROM teams WHERE teamId = ? AND eventId = ?',
                    [data.team1Id, match.eventId]
                );
                if (team1Rows.length === 0) {
                    await connection.rollback();
                    return { success: false, message: 'Team 1 not found in this event' };
                }
            }
            updates.push('team1Id = ?');
            values.push(data.team1Id);
        }

        // Валидация и обновление команды 2
        if (data.team2Id !== undefined) {
            if (data.team2Id !== null) {
                const [team2Rows] = await connection.query(
                    'SELECT teamId FROM teams WHERE teamId = ? AND eventId = ?',
                    [data.team2Id, match.eventId]
                );
                if (team2Rows.length === 0) {
                    await connection.rollback();
                    return { success: false, message: 'Team 2 not found in this event' };
                }
            }
            updates.push('team2Id = ?');
            values.push(data.team2Id);
        }

        if (data.setsTeam1 !== undefined) {
            updates.push('setsTeam1 = ?');
            values.push(data.setsTeam1);
        }
        if (data.setsTeam2 !== undefined) {
            updates.push('setsTeam2 = ?');
            values.push(data.setsTeam2);
        }

        // Обработка победителя и продвижение в следующий раунд
        if (data.winnerId !== undefined) {
            const winnerTeamId = data.winnerId;
            const team1Id = data.team1Id !== undefined ? data.team1Id : match.team1Id;
            const team2Id = data.team2Id !== undefined ? data.team2Id : match.team2Id;
            
            if (winnerTeamId !== null && winnerTeamId !== team1Id && winnerTeamId !== team2Id) {
                await connection.rollback();
                return { success: false, message: 'Winner must be one of the match teams' };
            }
            
            updates.push('winnerId = ?');
            values.push(winnerTeamId);
            updates.push('playedAt = NOW()');
            
            const stageLevel = match.stageLevel || 0;
            const maxStageLevel = await getMaxStageLevel(match.eventId);
            
            // Обработка полуфинала → финал и матч за 3-е место
            if (stageLevel === maxStageLevel - 1 && winnerTeamId !== null) {
                const loserTeamId = winnerTeamId === team1Id ? team2Id : team1Id;
                
                const [finalMatch] = await connection.query(
                    'SELECT matchId, team1Id, team2Id FROM matches WHERE eventId = ? AND stageLevel = ? AND matchIndex = 1',
                    [match.eventId, maxStageLevel]
                );
                
                const [thirdPlaceMatch] = await connection.query(
                    'SELECT matchId, team1Id, team2Id FROM matches WHERE eventId = ? AND stageLevel = ? AND matchIndex = 2',
                    [match.eventId, maxStageLevel]
                );
                
                if (finalMatch.length > 0) {
                    if (finalMatch[0].team1Id === null) {
                        await connection.query(
                            'UPDATE matches SET team1Id = ? WHERE matchId = ?',
                            [winnerTeamId, finalMatch[0].matchId]
                        );
                    } else if (finalMatch[0].team2Id === null) {
                        await connection.query(
                            'UPDATE matches SET team2Id = ? WHERE matchId = ?',
                            [winnerTeamId, finalMatch[0].matchId]
                        );
                    }
                }
                
                if (thirdPlaceMatch.length > 0 && loserTeamId) {
                    if (thirdPlaceMatch[0].team1Id === null) {
                        await connection.query(
                            'UPDATE matches SET team1Id = ? WHERE matchId = ?',
                            [loserTeamId, thirdPlaceMatch[0].matchId]
                        );
                    } else if (thirdPlaceMatch[0].team2Id === null) {
                        await connection.query(
                            'UPDATE matches SET team2Id = ? WHERE matchId = ?',
                            [loserTeamId, thirdPlaceMatch[0].matchId]
                        );
                    }
                }
            }
            
            // Продвижение победителя в следующий раунд
            if (stageLevel < maxStageLevel - 1 && winnerTeamId !== null) {
                const parentMatchIndex = Math.ceil(match.matchIndex / 2);
                const [nextMatch] = await connection.query(
                    'SELECT matchId, team1Id, team2Id FROM matches WHERE eventId = ? AND stageLevel = ? AND matchIndex = ?',
                    [match.eventId, stageLevel + 1, parentMatchIndex]
                );
                
                if (nextMatch.length > 0) {
                    if (nextMatch[0].team1Id === null) {
                        await connection.query(
                            'UPDATE matches SET team1Id = ? WHERE matchId = ?',
                            [winnerTeamId, nextMatch[0].matchId]
                        );
                    } else if (nextMatch[0].team2Id === null) {
                        await connection.query(
                            'UPDATE matches SET team2Id = ? WHERE matchId = ?',
                            [winnerTeamId, nextMatch[0].matchId]
                        );
                    }
                }
            }
        }

        if (updates.length === 0) {
            await connection.rollback();
            return { success: false, message: 'No data to update' };
        }

        updates.push('updatedAt = NOW()');
        values.push(matchId);

        await connection.query(
            `UPDATE matches SET ${updates.join(', ')} WHERE matchId = ?`,
            values
        );

        await connection.commit();

        return { 
            success: true, 
            message: 'Match updated'
        };
    } catch (error) {
        await connection.rollback();
        console.error('Error updating match:', error);
        return { success: false, message: 'Error updating match: ' + error.message };
    } finally {
        connection.release();
    }
}

// ==================== Создание плей-офф ====================

/**
 * Построение структуры матчей плей-офф на основе входных данных
 */
function buildPlayoffMatchStructure(eventId, matches, slots) {
    const result = [];
    
    const slotTeamMap = {};
    if (slots && Array.isArray(slots)) {
        slots.forEach(slot => {
            if (slot.teamId) {
                slotTeamMap[slot.id] = slot.teamId;
            }
        });
    }
    
    const maxStageLevel = Math.max(...matches.map(m => m.stageLevel || 0));
    
    for (const match of matches) {
        let team1Id = null;
        let team2Id = null;
        
        const slot1Id = match.slot1Id !== undefined ? match.slot1Id : match.team1Slot;
        const slot2Id = match.slot2Id !== undefined ? match.slot2Id : match.team2Slot;
        
        if (slot1Id !== undefined && slot1Id !== null) {
            team1Id = slotTeamMap[slot1Id] || null;
        }
        if (!team1Id && match.team1Id) {
            team1Id = match.team1Id;
        }
        
        if (slot2Id !== undefined && slot2Id !== null) {
            team2Id = slotTeamMap[slot2Id] || null;
        }
        if (!team2Id && match.team2Id) {
            team2Id = match.team2Id;
        }
        
        const isBye = (match.isBye1 || match.isBye2) || false;
        let stageLevel = match.stageLevel || 1;
        let matchIndex = match.matchIndex || 1;
        const isThirdPlace = match.isThirdPlace || false;
        
        if (isThirdPlace) {
            stageLevel = maxStageLevel;
            matchIndex = 2;
        }
        
        let winnerId = null;
        if (isBye) {
            winnerId = team1Id || team2Id || null;
        }
        
        let nextStageLevel = null;
        let nextMatchIndex = null;
        
        if (!isThirdPlace && stageLevel < maxStageLevel) {
            const parentIndex = Math.ceil(matchIndex / 2);
            nextStageLevel = stageLevel + 1;
            nextMatchIndex = parentIndex;
        }
        
        result.push({
            eventId: eventId,
            stageLevel: stageLevel,
            matchIndex: matchIndex,
            team1Id: team1Id,
            team2Id: team2Id,
            nextMatchId: null,
            nextStageLevel: nextStageLevel,
            nextMatchIndex: nextMatchIndex,
            isBye: isBye,
            winnerId: winnerId,
            isThirdPlace: isThirdPlace
        });
    }
    
    result.sort((a, b) => {
        if (a.stageLevel !== b.stageLevel) return a.stageLevel - b.stageLevel;
        return a.matchIndex - b.matchIndex;
    });
    
    return result;
}

/**
 * Создание структуры плей-офф турнира
 * Удаляет существующие матчи плей-офф и создает новые
 */
export async function createPlayoffMatches(eventId, bracketData, creatorId) {
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        const [eventRows] = await connection.query(
            'SELECT creatorId FROM events WHERE eventId = ?',
            [eventId]
        );
        if (eventRows.length === 0) {
            await connection.rollback();
            return { success: false, message: 'Event not found' };
        }
        if (eventRows[0].creatorId !== creatorId) {
            await connection.rollback();
            return { success: false, message: 'Only the organizer can create playoffs' };
        }

        const [tournamentRows] = await connection.query(
            'SELECT status FROM tournaments WHERE eventId = ?',
            [eventId]
        );
        if (tournamentRows.length === 0) {
            await connection.rollback();
            return { success: false, message: 'Tournament not found' };
        }
        if (tournamentRows[0].status !== 'groupStage') {
            await connection.rollback();
            return { success: false, message: 'Tournament is not in group stage' };
        }

        // Удаление существующих матчей плей-офф
        await connection.query(
            'DELETE FROM matches WHERE eventId = ? AND stageLevel > 0',
            [eventId]
        );

        const { matches, slots } = bracketData;
        
        if (!matches || !Array.isArray(matches) || matches.length === 0) {
            await connection.rollback();
            return { success: false, message: 'No matches to create' };
        }

        const matchStructure = buildPlayoffMatchStructure(eventId, matches, slots || []);
        
        let createdCount = 0;
        const insertedMatches = [];

        // Вставка всех матчей
        for (const matchData of matchStructure) {
            // Проверка существования команд
            if (matchData.team1Id) {
                const [team1Check] = await connection.query(
                    'SELECT teamId FROM teams WHERE teamId = ? AND eventId = ?',
                    [matchData.team1Id, eventId]
                );
                if (team1Check.length === 0) {
                    await connection.rollback();
                    return { success: false, message: `Team ${matchData.team1Id} not found in event` };
                }
            }
            if (matchData.team2Id) {
                const [team2Check] = await connection.query(
                    'SELECT teamId FROM teams WHERE teamId = ? AND eventId = ?',
                    [matchData.team2Id, eventId]
                );
                if (team2Check.length === 0) {
                    await connection.rollback();
                    return { success: false, message: `Team ${matchData.team2Id} not found in event` };
                }
            }

            // Победитель для BYE-матчей первого раунда
            let winnerId = null;
            if (matchData.isBye && matchData.stageLevel === 1) {
                winnerId = matchData.team1Id || matchData.team2Id || null;
            }

            const [result] = await connection.query(
                `INSERT INTO matches 
                 (eventId, stageLevel, matchIndex, team1Id, team2Id, setsTeam1, setsTeam2, winnerId, isBye)
                 VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?)`,
                [eventId, matchData.stageLevel, matchData.matchIndex, 
                 matchData.team1Id, matchData.team2Id, 
                 winnerId,
                 matchData.isBye || false]
            );
            
            matchData.matchId = result.insertId;
            insertedMatches.push(matchData);
            createdCount++;
        }

        // Обновление ссылок на следующий матч
        const maxStageLevel = Math.max(...insertedMatches.map(m => m.stageLevel || 0));
        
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

        // Продвижение команд из BYE-матчей первого раунда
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

        await connection.query(
            'UPDATE tournaments SET status = ? WHERE eventId = ?',
            ['playoff', eventId]
        );

        await connection.commit();
        
        return { 
            success: true, 
            message: `Playoff created (${createdCount} matches)`,
            matchesCount: createdCount
        };
    } catch (error) {
        await connection.rollback();
        console.error('Error creating playoffs:', error);
        return { success: false, message: 'Error creating playoffs: ' + error.message };
    } finally {
        connection.release();
    }
}