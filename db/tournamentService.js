import pool from './pool.js';

// ==================== Вспомогательные функции ====================

async function advanceTeamToMatch(connection, teamId, targetMatchId, slot) {
    if (!targetMatchId || !teamId) return;
    
    const [targetMatch] = await connection.query(
        'SELECT * FROM matches WHERE matchId = ?',
        [targetMatchId]
    );
    
    if (targetMatch.length === 0) return;
    const tm = targetMatch[0];
    if (tm.winnerId) return;
    
    // Ставим команду в указанный слот
    if (slot === 'team1' && !tm.team1Id) {
        await connection.query('UPDATE matches SET team1Id = ? WHERE matchId = ?', [teamId, tm.matchId]);
    } else if (slot === 'team2' && !tm.team2Id) {
        await connection.query('UPDATE matches SET team2Id = ? WHERE matchId = ?', [teamId, tm.matchId]);
    } else if (!tm.team1Id) {
        await connection.query('UPDATE matches SET team1Id = ? WHERE matchId = ?', [teamId, tm.matchId]);
    } else if (!tm.team2Id) {
        await connection.query('UPDATE matches SET team2Id = ? WHERE matchId = ?', [teamId, tm.matchId]);
    }
    
    // Проверяем BYE
    const [updated] = await connection.query('SELECT * FROM matches WHERE matchId = ?', [targetMatchId]);
    if (updated.length > 0) {
        const ut = updated[0];
        const hasTeam1 = ut.team1Id !== null;
        const hasTeam2 = ut.team2Id !== null;
        const isBye1 = ut.team1Source === 'bye' || ut.isBye1;
        const isBye2 = ut.team2Source === 'bye' || ut.isBye2;
        
        if (hasTeam1 && !hasTeam2 && (isBye2 || ut.isBye) && !ut.winnerId) {
            await completeByeMatch(connection, ut.matchId, ut.team1Id, 'team1');
            if (ut.nextMatchId) {
                await advanceTeamToMatch(connection, ut.team1Id, ut.nextMatchId, ut.nextMatchSlot || 'team1');
            }
        } else if (!hasTeam1 && hasTeam2 && (isBye1 || ut.isBye) && !ut.winnerId) {
            await completeByeMatch(connection, ut.matchId, ut.team2Id, 'team2');
            if (ut.nextMatchId) {
                await advanceTeamToMatch(connection, ut.team2Id, ut.nextMatchId, ut.nextMatchSlot || 'team1');
            }
        }
    }
}

async function completeByeMatch(connection, matchId, winnerTeamId, winnerSide) {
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

// ==================== Сервис управления турнирами ====================

export async function activateTournament(eventId, data) {
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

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

        let tournamentStatus;
        if (format === 'playoff' || format === 'Олимпийская система (на вылет)') {
            tournamentStatus = 'playoff';
        } else if (format === 'doubleElimination' || format === 'Двойное выбывание (Double Elimination)') {
            tournamentStatus = 'playoff';
        } else if (format === 'king' || format === 'Король корта (каждый с каждым)') {
            tournamentStatus = 'groupStage';
        } else {
            tournamentStatus = 'groupStage';
        }

        await connection.query('UPDATE events SET status = ? WHERE eventId = ?', ['confirmed', eventId]);

        const isPlayoffFormat = format === 'playoff' || 
                                format === 'Олимпийская система (на вылет)' ||
                                format === 'doubleElimination' || 
                                format === 'Двойное выбывание (Double Elimination)';
        
        const safeGroupCount = isPlayoffFormat ? null : (groupCount || null);
        const safeAdvanceCount = isPlayoffFormat ? null : (advanceCount || null);

        await connection.query(
            `UPDATE tournaments SET status = ?, format = ?, groupCount = ?, advanceCount = ?, teamPlacement = ? WHERE eventId = ?`,
            [tournamentStatus, format, safeGroupCount, safeAdvanceCount, teamPlacement || 'auto', eventId]
        );

        // Удаление существующих матчей
        await connection.query('DELETE FROM matchsets WHERE matchId IN (SELECT matchId FROM matches WHERE eventId = ?)', [eventId]);
        await connection.query('DELETE FROM matches WHERE eventId = ?', [eventId]);

        // ===== ФОРМАТ "ДВОЙНОЕ ВЫБЫВАНИЕ" =====
        if (format === 'doubleElimination' || format === 'Двойное выбывание (Double Elimination)') {
            if (bracket && Array.isArray(bracket) && bracket.length > 0) {
                const matchIdMap = {};
                
                // Первый проход: вставляем все матчи
                for (const matchData of bracket) {
                    if (matchData.team1Id) {
                        const [t1] = await connection.query(
                            'SELECT teamId FROM teams WHERE teamId = ? AND eventId = ?',
                            [matchData.team1Id, eventId]
                        );
                        if (t1.length === 0) {
                            await connection.rollback();
                            return { success: false, message: `Team ${matchData.team1Id} not found` };
                        }
                    }
                    if (matchData.team2Id) {
                        const [t2] = await connection.query(
                            'SELECT teamId FROM teams WHERE teamId = ? AND eventId = ?',
                            [matchData.team2Id, eventId]
                        );
                        if (t2.length === 0) {
                            await connection.rollback();
                            return { success: false, message: `Team ${matchData.team2Id} not found` };
                        }
                    }

                    let winnerId = matchData.winnerId || null;
                    let setsTeam1 = 0;
                    let setsTeam2 = 0;
                    const isBye = matchData.isBye1 || matchData.isBye2;
                    
                    if (isBye && !winnerId) {
                        if (matchData.team1Id && !matchData.team2Id) {
                            winnerId = matchData.team1Id;
                            setsTeam1 = 2;
                            setsTeam2 = 0;
                        } else if (!matchData.team1Id && matchData.team2Id) {
                            winnerId = matchData.team2Id;
                            setsTeam1 = 0;
                            setsTeam2 = 2;
                        }
                    }

                    const [result] = await connection.query(
                        `INSERT INTO matches 
                         (eventId, stageLevel, matchIndex, team1Id, team2Id, setsTeam1, setsTeam2,
                          winnerId, isBye, bracket, team1Source, team2Source,
                          team1SourceMatchId, team2SourceMatchId,
                          nextMatchSlot, loserMatchSlot, playedAt)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                        [eventId,
                         matchData.stageLevel || 0,
                         matchData.matchIndex || 1,
                         matchData.team1Id || null,
                         matchData.team2Id || null,
                         setsTeam1, setsTeam2,
                         winnerId,
                         isBye,
                         matchData.bracket || 'winners',
                         matchData.team1Source || null,
                         matchData.team2Source || null,
                         null, null, // sourceMatchId — обновим во втором проходе
                         matchData.nextMatchSlot || null,
                         matchData.loserMatchSlot || null,
                         winnerId ? new Date() : null]
                    );
                    
                    matchIdMap[matchData.matchId] = result.insertId;
                    
                    if (winnerId && isBye) {
                        const setWinner = winnerId === matchData.team1Id ? 1 : 2;
                        const score1 = setWinner === 1 ? 21 : 0;
                        const score2 = setWinner === 2 ? 21 : 0;
                        
                        await connection.query(
                            `INSERT INTO matchsets (matchId, setNumber, team1Score, team2Score, winner) VALUES 
                             (?, 1, ?, ?, ?),
                             (?, 2, ?, ?, ?)`,
                            [result.insertId, score1, score2, setWinner,
                             result.insertId, score1, score2, setWinner]
                        );
                    }
                }

                // Второй проход: обновляем ВСЕ связи
                for (const matchData of bracket) {
                    const dbId = matchIdMap[matchData.matchId];
                    if (!dbId) continue;

                    const updates = {};
                    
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
                        const setStr = updateKeys.map(k => `${k} = ?`).join(', ');
                        const vals = updateKeys.map(k => updates[k]);
                        await connection.query(
                            `UPDATE matches SET ${setStr} WHERE matchId = ?`,
                            [...vals, dbId]
                        );
                    }
                }

                // Третий проход: продвигаем команды в порядке раундов
                const bracketOrder = { 'winners': 0, 'losers': 1, 'semifinal': 2, 'final': 3, 'third_place': 4 };
                const sortedMatches = [...bracket].sort((a, b) => {
                    const ba = bracketOrder[a.bracket] ?? 9;
                    const bb = bracketOrder[b.bracket] ?? 9;
                    if (ba !== bb) return ba - bb;
                    if ((a.stageLevel || 0) !== (b.stageLevel || 0)) return (a.stageLevel || 0) - (b.stageLevel || 0);
                    return (a.matchIndex || 0) - (b.matchIndex || 0);
                });
                
                                console.log('=== ТРЕТИЙ ПРОХОД: ПРОДВИЖЕНИЕ КОМАНД ===');
                
                for (const matchData of sortedMatches) {
                    const dbId = matchIdMap[matchData.matchId];
                    if (!dbId) continue;
                    
                    const [matchRow] = await connection.query('SELECT * FROM matches WHERE matchId = ?', [dbId]);
                    if (matchRow.length === 0) continue;
                    
                    const match = matchRow[0];
                    
                    console.log(`Processing match ${match.matchId}: bracket=${match.bracket}, stageLevel=${match.stageLevel}, matchIndex=${match.matchIndex}, winnerId=${match.winnerId}, nextMatchId=${match.nextMatchId}, nextMatchSlot=${match.nextMatchSlot}, loserMatchId=${match.loserMatchId}, loserMatchSlot=${match.loserMatchSlot}`);
                    
                    if (match.winnerId && match.nextMatchId) {
                        console.log(`  -> Advancing WINNER ${match.winnerId} to match ${match.nextMatchId}, slot=${match.nextMatchSlot}`);
                        await advanceTeamToMatch(connection, match.winnerId, match.nextMatchId, match.nextMatchSlot || 'team1');
                    }
                    
                    if (match.winnerId && match.loserMatchId && match.bracket === 'winners') {
                        const loserId = match.winnerId === match.team1Id ? match.team2Id : match.team1Id;
                        if (loserId) {
                            console.log(`  -> Advancing LOSER ${loserId} to match ${match.loserMatchId}, slot=${match.loserMatchSlot}`);
                            await advanceTeamToMatch(connection, loserId, match.loserMatchId, match.loserMatchSlot || 'team2');
                        }
                    }
                }
            }
        }

        // ===== ФОРМАТ "КОРОЛЬ КОРТА" =====
        if (format === 'king' || format === 'Король корта (каждый с каждым)') {
            const [teams] = await connection.query('SELECT teamId FROM teams WHERE eventId = ?', [eventId]);
            
            if (teams.length < 2) {
                await connection.rollback();
                return { success: false, message: 'Minimum 2 teams required' };
            }

            const teamIds = teams.map(t => t.teamId);
            let matchIndex = 1;
            
            for (let i = 0; i < teamIds.length; i++) {
                for (let j = i + 1; j < teamIds.length; j++) {
                    await connection.query(
                        `INSERT INTO matches (eventId, stageLevel, matchIndex, team1Id, team2Id, setsTeam1, setsTeam2)
                         VALUES (?, 0, ?, ?, ?, 0, 0)`,
                        [eventId, matchIndex++, teamIds[i], teamIds[j]]
                    );
                }
            }
        }

        // ===== ФОРМАТ "ГРУППОВОЙ ЭТАП + ПЛЕЙ-ОФФ" =====
        if (format === 'group' || format === 'Групповой этап + плей-офф') {
            if (groups) {
                await connection.query('UPDATE teams SET groupName = NULL WHERE eventId = ?', [eventId]);
                
                for (const [groupLetter, teamIds] of Object.entries(groups)) {
                    for (const teamId of teamIds) {
                        if (!teamId) continue;
                        await connection.query(
                            'UPDATE teams SET groupName = ? WHERE teamId = ? AND eventId = ?',
                            [groupLetter, teamId, eventId]
                        );
                    }
                }
                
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
                                `INSERT INTO matches (eventId, stageLevel, matchIndex, team1Id, team2Id, setsTeam1, setsTeam2)
                                 VALUES (?, 0, ?, ?, ?, 0, 0)`,
                                [eventId, globalMatchIndex++, teamIdList[i], teamIdList[j]]
                            );
                        }
                    }
                }
            }
        }

        // ===== ФОРМАТ "ОЛИМПИЙСКАЯ СИСТЕМА" =====
        if (format === 'playoff' || format === 'Олимпийская система (на вылет)') {
            if (bracket && bracket.length > 0) {
                const maxStageLevel = Math.max(...bracket.map(m => m.stageLevel || 0));
                const insertedMatches = [];
                
                for (const match of bracket) {
                    const stageLevel = match.stageLevel || 1;
                    const matchIndex = match.matchIndex || 1;
                    const team1Id = match.team1Id || null;
                    const team2Id = match.team2Id || null;
                    const isBye = match.isBye1 || match.isBye2 || false;
                    
                    let winnerId = null;
                    let setsTeam1 = 0;
                    let setsTeam2 = 0;
                    
                    if (isBye && stageLevel === 1) {
                        if (team1Id && !team2Id) {
                            winnerId = team1Id;
                            setsTeam1 = 2;
                        } else if (!team1Id && team2Id) {
                            winnerId = team2Id;
                            setsTeam2 = 2;
                        }
                    }
                    
                    const [result] = await connection.query(
                        `INSERT INTO matches (eventId, stageLevel, matchIndex, team1Id, team2Id, setsTeam1, setsTeam2, winnerId, isBye, playedAt)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                        [eventId, stageLevel, matchIndex, team1Id, team2Id, setsTeam1, setsTeam2, winnerId, isBye, winnerId ? new Date() : null]
                    );
                    
                    insertedMatches.push({
                        matchId: result.insertId, stageLevel, matchIndex,
                        team1Id, team2Id, isBye, winnerId,
                        isThirdPlace: match.isThirdPlace || false
                    });
                    
                    if (winnerId && isBye) {
                        const setWinner = winnerId === team1Id ? 1 : 2;
                        const score1 = setWinner === 1 ? 21 : 0;
                        const score2 = setWinner === 2 ? 21 : 0;
                        await connection.query(
                            `INSERT INTO matchsets (matchId, setNumber, team1Score, team2Score, winner) VALUES 
                             (?, 1, ?, ?, ?), (?, 2, ?, ?, ?)`,
                            [result.insertId, score1, score2, setWinner, result.insertId, score1, score2, setWinner]
                        );
                    }
                }
                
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
                
                for (const match of insertedMatches) {
                    if (match.isBye && match.stageLevel === 1 && match.winnerId) {
                        const parentMatchIndex = Math.ceil(match.matchIndex / 2);
                        
                        const [nextMatch] = await connection.query(
                            'SELECT matchId, team1Id, team2Id FROM matches WHERE eventId = ? AND stageLevel = ? AND matchIndex = ?',
                            [eventId, 2, parentMatchIndex]
                        );
                        
                        if (nextMatch.length > 0) {
                            const nm = nextMatch[0];
                            if (!nm.team1Id) {
                                await connection.query('UPDATE matches SET team1Id = ? WHERE matchId = ?', [match.winnerId, nm.matchId]);
                            } else if (!nm.team2Id) {
                                await connection.query('UPDATE matches SET team2Id = ? WHERE matchId = ?', [match.winnerId, nm.matchId]);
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

export async function deleteTournament(eventId) {
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        await connection.query('DELETE FROM matchsets WHERE matchId IN (SELECT matchId FROM matches WHERE eventId = ?)', [eventId]);
        await connection.query('DELETE FROM matches WHERE eventId = ?', [eventId]);
        await connection.query('DELETE tp FROM teamplayers tp JOIN teams t ON t.teamId = tp.teamId WHERE t.eventId = ?', [eventId]);
        await connection.query('DELETE FROM teams WHERE eventId = ?', [eventId]);
        await connection.query('DELETE FROM eventparticipants WHERE eventId = ?', [eventId]);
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