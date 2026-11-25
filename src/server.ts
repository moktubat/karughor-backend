import 'dotenv/config';

import mongoose from 'mongoose';
import { connectDB } from './config/database.js';
import app from './app.js';

const PORT: number | string = process.env.PORT || 5000;

connectDB();

const server = app.listen(PORT, () => {
    console.log(`🚀 Server running on port ${PORT} [${process.env.NODE_ENV}]`);
});

const gracefulShutdown = async (signal: string) => {
    server.close(async () => {
        await mongoose.disconnect();
        process.exit(0);
    });

    setTimeout(() => process.exit(1), 10000);
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));