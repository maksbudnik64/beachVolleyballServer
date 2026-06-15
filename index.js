import express from 'express'
import cors from 'cors'
import userRouter from './router.js'
import cookieParser from 'cookie-parser'

const port = 5000
const app = express()

app.use(cookieParser())
app.use(cors({
    origin: 'https://maksbudnik64.github.io',
    credentials: true  
}
))
app.use(express.json())    
app.use('/api', userRouter)

app.listen(port, () => console.log('SERVER STARTED ON PORT ' + port))