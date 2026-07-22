import pool from './pool.js';

/**
 * Обновление очков команд по результатам группового матча
 * Начисляет очки в зависимости от победителя и сетов:
 * - 3:0 → 3 очка победителю, 0 проигравшему
 * - 2:1 → 2 очка победителю, 1 проигравшему
 * - Ничья → по 1 очку каждой команде
 * Плей-офф матчи не учитываются (stageLevel !== 0)
 */
export async function updateTeamPoints(matchId) {
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        const [matchRows] = await connection.query(
            `SELECT eventId, team1Id, team2Id, winnerId, setsTeam1, setsTeam2, stageLevel 
             FROM matches WHERE matchId = ?`,
            [matchId]
        );
        
        if (matchRows.length === 0) {
            await connection.rollback();
            return { success: false, message: 'Match not found' };
        }
        
        const match = matchRows[0];
        
        // Плей-офф матчи не участвуют в начислении очков
        if (match.stageLevel !== 0) {
            await connection.commit();
            return { success: true, message: 'Playoff match, points not awarded' };
        }
        
        const team1Id = match.team1Id;
        const team2Id = match.team2Id;
        const winnerId = match.winnerId;
        const setsTeam1 = match.setsTeam1 || 0;
        const setsTeam2 = match.setsTeam2 || 0;
        
        let points1 = 0;
        let points2 = 0;
        
        // Расчет очков на основе результата матча
        if (winnerId === team1Id) {
            if (setsTeam2 === 0) {
                points1 = 3;
                points2 = 0;
            } else {
                points1 = 2;
                points2 = 1;
            }
        } else if (winnerId === team2Id) {
            if (setsTeam1 === 0) {
                points1 = 0;
                points2 = 3;
            } else {
                points1 = 1;
                points2 = 2;
            }
        } else {
            // Ничья
            points1 = 1;
            points2 = 1;
        }
        
        await connection.query(
            'UPDATE teams SET points = points + ? WHERE teamId = ? AND eventId = ?',
            [points1, team1Id, match.eventId]
        );
        
        await connection.query(
            'UPDATE teams SET points = points + ? WHERE teamId = ? AND eventId = ?',
            [points2, team2Id, match.eventId]
        );
        
        await connection.commit();
        
        return { 
            success: true, 
            message: 'Points updated',
            points: { team1: points1, team2: points2 }
        };
        
    } catch (error) {
        await connection.rollback();
        console.error('Error updating points:', error);
        return { success: false, message: 'Error updating points' };
    } finally {
        connection.release();
    }
}