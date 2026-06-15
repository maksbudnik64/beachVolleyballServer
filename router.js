import { Router } from 'express'
import bcrypt from 'bcrypt'
import { createUser, getUserByEmail, getUserById, createSession, getSession, deleteSession } from './serviceDB.js'

const userRouter = Router()

// ===== РЕГИСТРАЦИЯ =====
userRouter.post('/registration', async (req, res) => {
    try {
        const result = await createUser(req.body)

        if (result.success) {
            const sessionId = await createSession(result.user.userId)

            res.cookie('sessionId', sessionId, {
                httpOnly: true,
                secure: false,        
                sameSite: 'lax',
                maxAge: 30 * 24 * 60 * 60 * 1000
            })

            res.status(201).json(result)
        } else {
            res.status(409).json(result)
        }
    } catch (error) {
        console.error('Ошибка регистрации:', error)
        res.status(500).json({ success: false, message: 'Ошибка сервера' })
    }
})

// ===== ВХОД =====
userRouter.post('/login', async (req, res) => {
    try {
        const { email, password } = req.body
        
        if (!email || !password) {
            return res.status(400).json({ success: false, message: 'Email и пароль обязательны' })
        }

        const user = await getUserByEmail(email)

        if (!user) {
            return res.status(404).json({ success: false, message: 'Пользователь не найден' })
        }

        const validPassword = await bcrypt.compare(password, user.password)

        if (!validPassword) {
            return res.status(401).json({ success: false, message: 'Неверный пароль' })
        }

        const sessionId = await createSession(user.userId)

        res.cookie('sessionId', sessionId, {
            httpOnly: true,
            secure: false,
            sameSite: 'lax',
            maxAge: 30 * 24 * 60 * 60 * 1000
        })

        const { password: _, ...userWithoutPassword } = user
        res.status(200).json({ success: true, user: userWithoutPassword })
    } catch (error) {
        console.error('Ошибка входа:', error)
        res.status(500).json({ success: false, message: 'Ошибка сервера' })
    }
})

// ===== ПРОВЕРКА СЕССИИ (кто я?) =====
userRouter.get('/me', async (req, res) => {
    try {
        const sessionId = req.cookies?.sessionId

        if (!sessionId) {
            return res.status(401).json({ success: false, message: 'Не авторизован' })
        }

        const session = await getSession(sessionId)

        if (!session) {
            res.clearCookie('sessionId')
            return res.status(401).json({ success: false, message: 'Сессия истекла' })
        }

        res.status(200).json({ success: true, user: session })
    } catch (error) {
        console.error('Ошибка проверки сессии:', error)
        res.status(500).json({ success: false, message: 'Ошибка сервера' })
    }
})

// ===== ВЫХОД =====
userRouter.post('/logout', async (req, res) => {
    try {
        const sessionId = req.cookies?.sessionId

        if (sessionId) {
            await deleteSession(sessionId)
        }

        res.clearCookie('sessionId')
        res.status(200).json({ success: true, message: 'Вы вышли' })
    } catch (error) {
        console.error('Ошибка выхода:', error)
        res.status(500).json({ success: false, message: 'Ошибка сервера' })
    }
})

export default userRouter