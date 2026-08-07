import { Router } from 'express';
import { getTournamentBracket, getMatchesByEvent, updateMatch, createPlayoffMatches, getMatchSets, getMatchSetsForMatches } from '../db/matchService.js';
import { updateTeamPoints } from '../db/groupService.js';
import { requireAuth } from '../middleware/auth.js';
import { requireEventOrganizer } from '../middleware/eventAccess.js';
import { asyncHandler } from '../middleware/errorHandler.js';

const matchRouter = Router({ mergeParams: true });

// ==================== Маршруты для работы с матчами ====================

/** Получение турнирной сетки (требуется авторизация) */
matchRouter.get('/bracket', requireAuth, asyncHandler(async (req, res) => {
    const bracket = await getTournamentBracket(req.params.eventId);
    res.json({ success: true, matches: bracket });
}));

/** Получение всех матчей события (требуется авторизация) */
matchRouter.get('/', requireAuth, asyncHandler(async (req, res) => {
    const data = await getMatchesByEvent(req.params.eventId);
    res.json({ success: true, ...data });
}));

/** 
 * Обновление матча (требуется авторизация)
 * При указании победителя автоматически обновляются очки команды
 */
matchRouter.put('/:matchId', requireAuth, asyncHandler(async (req, res) => {
    const { matchId } = req.params;
    const data = req.body;

    const result = await updateMatch(matchId, data, req.user.userId);
    if (!result.success) {
        return res.status(400).json(result);
    }

    // Автоматическое обновление очков при выборе победителя
    if (data.winnerId) {
        const pointsResult = await updateTeamPoints(matchId);
        if (!pointsResult.success) {
            console.warn('Points update failed:', pointsResult.message);
        }
        result.points = pointsResult.points;
    }

    res.json(result);
}));

/** Создание плей-офф (требуется авторизация и права организатора) */
matchRouter.post('/playoff', requireAuth, requireEventOrganizer(), asyncHandler(async (req, res) => {
    const { bracket, slots } = req.body;

    if (!bracket?.length) {
        return res.status(400).json({ 
            success: false, 
            message: 'No data for playoff creation' 
        });
    }

    const result = await createPlayoffMatches(
        req.params.eventId, 
        { matches: bracket, slots }, 
        req.user.userId
    );
    res.status(result.success ? 200 : 400).json(result);
}));

/** Получение сетов матча */
matchRouter.get('/:matchId/sets', asyncHandler(async (req, res) => {
    const sets = await getMatchSets(req.params.matchId);
    res.json({ success: true, sets });
}));

/** Получение сетов для нескольких матчей */
matchRouter.get('/sets', asyncHandler(async (req, res) => {
    const matchIds = req.query.matchIds;
    if (!matchIds) {
        return res.json({ success: true, setsMap: {} });
    }
    
    const ids = matchIds.split(',').map(Number).filter(id => !isNaN(id));
    const setsMap = await getMatchSetsForMatches(ids);
    res.json({ success: true, setsMap });
}));

export default matchRouter;