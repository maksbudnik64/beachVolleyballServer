import pool from './pool.js';

// ==================== Вспомогательные функции ====================

function nextPowerOfTwo(n) {
    let p = 1;
    while (p < n) p <<= 1;
    return p;
}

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

async function getMaxStageLevel(eventId) {
    const [rows] = await pool.query(
        'SELECT MAX(stageLevel) as maxLevel FROM matches WHERE eventId = ?',
        [eventId]
    );
    return rows[0]?.maxLevel || 0;
}

// ==================== Получение данных ====================

export async function getTournamentBracket(eventId) {
    const [rows] = await pool.query(
        `SELECT 
            m.*,
            t1.teamId as team1TeamId,
            t2.teamId as team2TeamId
         FROM matches m
         LEFT JOIN teams t1 ON t1.teamId = m.team1Id
         LEFT JOIN teams t2 ON t2.teamId = m.team2Id
         WHERE m.eventId = ?
         ORDER BY 
            FIELD(m.bracket, 'winners', 'losers', 'semifinal', 'final', 'third_place'),
            m.stageLevel, 
            m.matchIndex`,
        [eventId]
    );
    
    const result = [];
    for (const row of rows) {
        let team1Players = [];
        let team2Players = [];
        
        // Используем оригинальные team1Id/team2Id из matches
        if (row.team1Id) {
            const [players1] = await pool.query(
                `SELECT u.userId, u.name, u.surname 
                 FROM teamplayers tp 
                 JOIN users u ON u.userId = tp.userId 
                 WHERE tp.teamId = ?`,
                [row.team1Id]
            );
            team1Players = players1;
        }
        
        if (row.team2Id) {
            const [players2] = await pool.query(
                `SELECT u.userId, u.name, u.surname 
                 FROM teamplayers tp 
                 JOIN users u ON u.userId = tp.userId 
                 WHERE tp.teamId = ?`,
                [row.team2Id]
            );
            team2Players = players2;
        }
        
        result.push({
            ...row,
            team1Players,
            team2Players
        });
    }
    
    return result;
}
export async function getMatchesByEvent(eventId) {
    const matches = await getTournamentBracket(eventId);
    
    const filtered = matches.filter(m => m.eventId === parseInt(eventId));
    
    if (filtered.length === 0) {
        return {
            totalRounds: 0,
            totalMatches: 0,
            rounds: {},
            matches: []
        };
    }
    
    // Определяем, является ли турнир Double Elimination
    const isDE = filtered.some(m => m.bracket === 'losers' || m.bracket === 'winners');
    
    if (isDE) {
        // Группировка для DE
        const grouped = {
            winners: {},
            losers: {},
            semifinals: [],
            thirdPlace: [],
            final: []
        };
        
        filtered.forEach(match => {
            if (match.bracket === 'winners') {
                const level = match.stageLevel || 0;
                const roundName = getRoundName(level, Math.max(...filtered.map(m => m.stageLevel || 0)));
                if (!grouped.winners[roundName]) grouped.winners[roundName] = [];
                grouped.winners[roundName].push(match);
            } else if (match.bracket === 'losers') {
                const level = match.stageLevel || 0;
                const roundName = `Раунд ${level}`;
                if (!grouped.losers[roundName]) grouped.losers[roundName] = [];
                grouped.losers[roundName].push(match);
            } else if (match.bracket === 'semifinal') {
                grouped.semifinals.push(match);
            } else if (match.bracket === 'third_place') {
                grouped.thirdPlace.push(match);
            } else if (match.bracket === 'final') {
                grouped.final.push(match);
            }
        });
        
        return {
            isDE: true,
            totalRounds: 0,
            totalMatches: filtered.length,
            rounds: grouped,
            matches: filtered
        };
    }
    
    // Стандартная группировка
    const grouped = {};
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

// ==================== Вспомогательная функция для продвижения по BYE-матчам ====================

async function advanceTeamToMatch(connection, teamId, targetMatchId, slot) {
    console.log(`[advanceTeamToMatch] START: teamId=${teamId}, targetMatchId=${targetMatchId}, slot=${slot}`);
    
    if (!targetMatchId || !teamId) {
        console.log(`[advanceTeamToMatch] EXIT: missing targetMatchId or teamId`);
        return;
    }
    
    const [targetMatch] = await connection.query(
        'SELECT * FROM matches WHERE matchId = ?',
        [targetMatchId]
    );
    
    if (targetMatch.length === 0) {
        console.log(`[advanceTeamToMatch] EXIT: target match not found`);
        return;
    }
    
    const tm = targetMatch[0];
    console.log(`[advanceTeamToMatch] Target match: team1Id=${tm.team1Id}, team2Id=${tm.team2Id}, winnerId=${tm.winnerId}, team1Source=${tm.team1Source}, team2Source=${tm.team2Source}, team1SourceMatchId=${tm.team1SourceMatchId}, team2SourceMatchId=${tm.team2SourceMatchId}`);
    
    if (tm.winnerId) {
        console.log(`[advanceTeamToMatch] EXIT: match already has winner`);
        return;
    }
    
    let placed = false;
    
    // Ставим команду в указанный слот
    if (slot === 'team1' && !tm.team1Id) {
        await connection.query('UPDATE matches SET team1Id = ? WHERE matchId = ?', [teamId, tm.matchId]);
        placed = true;
        console.log(`[advanceTeamToMatch] PLACED in team1 (slot specified)`);
    } else if (slot === 'team2' && !tm.team2Id) {
        await connection.query('UPDATE matches SET team2Id = ? WHERE matchId = ?', [teamId, tm.matchId]);
        placed = true;
        console.log(`[advanceTeamToMatch] PLACED in team2 (slot specified)`);
    } else if (!tm.team1Id) {
        await connection.query('UPDATE matches SET team1Id = ? WHERE matchId = ?', [teamId, tm.matchId]);
        placed = true;
        console.log(`[advanceTeamToMatch] PLACED in team1 (fallback)`);
    } else if (!tm.team2Id) {
        await connection.query('UPDATE matches SET team2Id = ? WHERE matchId = ?', [teamId, tm.matchId]);
        placed = true;
        console.log(`[advanceTeamToMatch] PLACED in team2 (fallback)`);
    } else {
        console.log(`[advanceTeamToMatch] EXIT: both slots occupied`);
    }
    
    if (!placed) return;
    
    // Проверяем BYE
    const [updated] = await connection.query('SELECT * FROM matches WHERE matchId = ?', [targetMatchId]);
    if (updated.length > 0) {
        const ut = updated[0];
        const hasTeam1 = ut.team1Id !== null;
        const hasTeam2 = ut.team2Id !== null;
        const isBye1 = ut.team1Source === 'bye' || ut.isBye1;
        const isBye2 = ut.team2Source === 'bye' || ut.isBye2;
        
        console.log(`[advanceTeamToMatch] After update: team1Id=${ut.team1Id}, team2Id=${ut.team2Id}, hasTeam1=${hasTeam1}, hasTeam2=${hasTeam2}, isBye1=${isBye1}, isBye2=${isBye2}`);
        
        if (hasTeam1 && !hasTeam2 && (isBye2 || ut.isBye) && !ut.winnerId) {
            console.log(`[advanceTeamToMatch] BYE detected: team1 completes match`);
            await completeByeMatch(connection, ut.matchId, ut.team1Id, 'team1');
            if (ut.nextMatchId) {
                console.log(`[advanceTeamToMatch] Advancing winner to next match: ${ut.nextMatchId}, slot=${ut.nextMatchSlot}`);
                await advanceTeamToMatch(connection, ut.team1Id, ut.nextMatchId, ut.nextMatchSlot || 'team1');
            }
        } else if (!hasTeam1 && hasTeam2 && (isBye1 || ut.isBye) && !ut.winnerId) {
            console.log(`[advanceTeamToMatch] BYE detected: team2 completes match`);
            await completeByeMatch(connection, ut.matchId, ut.team2Id, 'team2');
            if (ut.nextMatchId) {
                console.log(`[advanceTeamToMatch] Advancing winner to next match: ${ut.nextMatchId}, slot=${ut.nextMatchSlot}`);
                await advanceTeamToMatch(connection, ut.team2Id, ut.nextMatchId, ut.nextMatchSlot || 'team1');
            }
        }
    }
}

async function completeByeMatch(connection, matchId, winnerTeamId, winnerSide) {
    console.log(`[completeByeMatch] matchId=${matchId}, winnerTeamId=${winnerTeamId}, side=${winnerSide}`);
    
    const setsTeam1 = winnerSide === 'team1' ? 2 : 0;
    const setsTeam2 = winnerSide === 'team2' ? 2 : 0;
    const setWinner = winnerSide === 'team1' ? 1 : 2;
    const score1 = setWinner === 1 ? 21 : 0;
    const score2 = setWinner === 2 ? 21 : 0;
    
    await connection.query(
        'UPDATE matches SET winnerId = ?, setsTeam1 = ?, setsTeam2 = ?, playedAt = NOW() WHERE matchId = ?',
        [winnerTeamId, setsTeam1, setsTeam2, matchId]
    );
    
    const [existingSets] = await connection.query(
        'SELECT COUNT(*) as cnt FROM matchsets WHERE matchId = ?',
        [matchId]
    );
    
    if (existingSets[0].cnt === 0) {
        await connection.query(
            `INSERT INTO matchsets (matchId, setNumber, team1Score, team2Score, winner) VALUES 
             (?, 1, ?, ?, ?),
             (?, 2, ?, ?, ?)`,
            [matchId, score1, score2, setWinner, matchId, score1, score2, setWinner]
        );
    }
}

// ==================== Обновление матча ====================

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

        // Обработка победителя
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
            
            const loserTeamId = winnerTeamId === team1Id ? team2Id : team1Id;
            
             // Продвижение победителя в следующий матч
            if (match.nextMatchId && winnerTeamId !== null) {
                await advanceTeamToMatch(connection, winnerTeamId, match.nextMatchId, matchId);
            }
            
            // Продвижение проигравшего в нижнюю сетку (для DE)
            if (match.loserMatchId && loserTeamId && match.bracket === 'winners') {
                await advanceTeamToMatch(connection, loserTeamId, match.loserMatchId, matchId);
            }
            
            // Для полуфиналов DE — продвижение в финал и матч за 3-е место
            if (match.bracket === 'semifinal' && winnerTeamId !== null) {
                const [finalMatch] = await connection.query(
                    'SELECT matchId, team1Id, team2Id FROM matches WHERE eventId = ? AND bracket = ?',
                    [match.eventId, 'final']
                );
                const [thirdPlaceMatch] = await connection.query(
                    'SELECT matchId, team1Id, team2Id FROM matches WHERE eventId = ? AND bracket = ?',
                    [match.eventId, 'third_place']
                );
                
                if (finalMatch.length > 0) {
                    if (!finalMatch[0].team1Id) {
                        await connection.query('UPDATE matches SET team1Id = ? WHERE matchId = ?', [winnerTeamId, finalMatch[0].matchId]);
                    } else if (!finalMatch[0].team2Id) {
                        await connection.query('UPDATE matches SET team2Id = ? WHERE matchId = ?', [winnerTeamId, finalMatch[0].matchId]);
                    }
                }
                
                if (thirdPlaceMatch.length > 0 && loserTeamId) {
                    if (!thirdPlaceMatch[0].team1Id) {
                        await connection.query('UPDATE matches SET team1Id = ? WHERE matchId = ?', [loserTeamId, thirdPlaceMatch[0].matchId]);
                    } else if (!thirdPlaceMatch[0].team2Id) {
                        await connection.query('UPDATE matches SET team2Id = ? WHERE matchId = ?', [loserTeamId, thirdPlaceMatch[0].matchId]);
                    }
                }
            }
            
            // Для финала DE — турнир завершён
            if (match.bracket === 'final' && winnerTeamId !== null) {
                await connection.query(
                    'UPDATE tournaments SET status = ? WHERE eventId = ?',
                    ['finished', match.eventId]
                );
            }
        }

        if (updates.length === 0 && !data.sets) {
            await connection.rollback();
            return { success: false, message: 'No data to update' };
        }

        if (updates.length > 0) {
            updates.push('updatedAt = NOW()');
            values.push(matchId);

            await connection.query(
                `UPDATE matches SET ${updates.join(', ')} WHERE matchId = ?`,
                values
            );
        }

        // Сохранение сетов
        if (data.sets && Array.isArray(data.sets)) {
            await connection.query('DELETE FROM matchsets WHERE matchId = ?', [matchId]);
            
            for (let i = 0; i < data.sets.length; i++) {
                const set = data.sets[i];
                await connection.query(
                    `INSERT INTO matchsets (matchId, setNumber, team1Score, team2Score, winner) 
                     VALUES (?, ?, ?, ?, ?)`,
                    [matchId, i + 1, set.team1 || 0, set.team2 || 0, set.winner || null]
                );
            }
        }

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
        
        result.push({
            eventId: eventId,
            stageLevel: stageLevel,
            matchIndex: matchIndex,
            team1Id: team1Id,
            team2Id: team2Id,
            nextMatchId: null,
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
        if (tournamentRows[0].status !== 'groupStage' && tournamentRows[0].status !== 'registration') {
            await connection.rollback();
            return { success: false, message: 'Tournament is not in group stage or registration' };
        }

        // Удаление существующих матчей плей-офф и DE
        await connection.query(
            'DELETE FROM matches WHERE eventId = ? AND (stageLevel > 0 OR bracket IS NOT NULL)',
            [eventId]
        );

        // Определяем формат данных
        const isDoubleElimination = Array.isArray(bracketData) && 
            bracketData.length > 0 && 
            (bracketData[0].bracket === 'winners' || bracketData[0].bracket === 'losers');
        
        const isOlympicSystem = bracketData.matches && bracketData.slots;

        let createdCount = 0;

        if (isDoubleElimination) {
            // ============================================================
            // DOUBLE ELIMINATION
            // ============================================================
            const matches = bracketData;
            const matchIdMap = {}; // generator matchId -> db matchId

            // Первый проход: вставляем все матчи
            for (const matchData of matches) {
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

                const [result] = await connection.query(
                    `INSERT INTO matches 
                     (eventId, stageLevel, matchIndex, team1Id, team2Id, setsTeam1, setsTeam2, 
                      winnerId, isBye, bracket, 
                      team1SourceMatchId, team2SourceMatchId, team1Source, team2Source,
                      nextMatchId, loserMatchId)
                     VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [eventId, 
                     matchData.stageLevel || 0, 
                     matchData.matchIndex || 1, 
                     matchData.team1Id || null, 
                     matchData.team2Id || null, 
                     matchData.winnerId || null,
                     matchData.isBye1 || matchData.isBye2 || false,
                     matchData.bracket || 'winners',
                     null, // team1SourceMatchId — обновим во втором проходе
                     null, // team2SourceMatchId — обновим во втором проходе
                     matchData.team1Source || null,
                     matchData.team2Source || null,
                     null, // nextMatchId — обновим во втором проходе
                     null  // loserMatchId — обновим во втором проходе
                    ]
                );
                
                matchIdMap[matchData.matchId] = result.insertId;
                createdCount++;
            }

            // Второй проход: обновляем все связи
            for (const matchData of matches) {
                const dbId = matchIdMap[matchData.matchId];
                if (!dbId) continue;

                const updates = {};
                const updateValues = [];

                if (matchData.nextMatchId && matchIdMap[matchData.nextMatchId]) {
                    updates.nextMatchId = matchIdMap[matchData.nextMatchId];
                }
                if (matchData.loserMatchId && matchIdMap[matchData.loserMatchId]) {
                    updates.loserMatchId = matchIdMap[matchData.loserMatchId];
                }
                if (matchData.team1SourceMatchId && matchIdMap[matchData.team1SourceMatchId]) {
                    updates.team1SourceMatchId = matchIdMap[matchData.team1SourceMatchId];
                }
                if (matchData.team2SourceMatchId && matchIdMap[matchData.team2SourceMatchId]) {
                    updates.team2SourceMatchId = matchIdMap[matchData.team2SourceMatchId];
                }

                const updateKeys = Object.keys(updates);
                if (updateKeys.length > 0) {
                    const setClauses = updateKeys.map(k => `${k} = ?`).join(', ');
                    const vals = updateKeys.map(k => updates[k]);
                    
                    await connection.query(
                        `UPDATE matches SET ${setClauses} WHERE matchId = ?`,
                        [...vals, dbId]
                    );
                }
            }

        } else if (isOlympicSystem) {
            // ============================================================
            // ОЛИМПИЙСКАЯ СИСТЕМА
            // ============================================================
            const { matches, slots } = bracketData;
            
            if (!matches || !Array.isArray(matches) || matches.length === 0) {
                await connection.rollback();
                return { success: false, message: 'No matches to create' };
            }

            const matchStructure = buildPlayoffMatchStructure(eventId, matches, slots || []);
            const insertedMatches = [];
            
            for (const matchData of matchStructure) {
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
                
                matchData.dbMatchId = result.insertId;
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
                            [nextMatch[0].matchId, match.dbMatchId]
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
        } else {
            await connection.rollback();
            return { success: false, message: 'Invalid bracket data format' };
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

// ==================== Сеты ====================

export async function saveMatchSets(matchId, sets) {
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();
        
        await connection.query('DELETE FROM matchsets WHERE matchId = ?', [matchId]);
        
        for (let i = 0; i < sets.length; i++) {
            const set = sets[i];
            await connection.query(
                `INSERT INTO matchsets (matchId, setNumber, team1Score, team2Score, winner) 
                 VALUES (?, ?, ?, ?, ?)`,
                [matchId, i + 1, set.team1 || set.team1Score || 0, set.team2 || set.team2Score || 0, set.winner || null]
            );
        }
        
        await connection.commit();
        return { success: true };
    } catch (error) {
        await connection.rollback();
        console.error('Error saving match sets:', error);
        return { success: false, message: 'Error saving sets' };
    } finally {
        connection.release();
    }
}

export async function getMatchSets(matchId) {
    const [rows] = await pool.query(
        'SELECT * FROM matchsets WHERE matchId = ? ORDER BY setNumber',
        [matchId]
    );
    return rows;
}

export async function getMatchSetsForMatches(matchIds) {
    if (!matchIds || matchIds.length === 0) return {};
    const placeholders = matchIds.map(() => '?').join(',');
    const [rows] = await pool.query(
        `SELECT * FROM matchsets WHERE matchId IN (${placeholders}) ORDER BY matchId, setNumber`,
        matchIds
    );
    
    const result = {};
    rows.forEach(row => {
        if (!result[row.matchId]) result[row.matchId] = [];
        result[row.matchId].push(row);
    });
    return result;
}