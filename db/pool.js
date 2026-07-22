import mysql from 'mysql2'

const pool = mysql.createPool({
    host: 'localhost',
    user: 'root',
    password: 'Buzova_bomba27112006',
    database: 'beachvolleyballdb'
}).promise()

export default pool