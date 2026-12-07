import 'dotenv/config';

import mongoose from 'mongoose';
import { connectDB } from './config/database.js';
import app from './app.js';
import { startAutoCancelScheduler } from './jobs/autoCancel.job.js';

const PORT: number | string = process.env.PORT || 5000;

connectDB();

// HIGH-11: unconfirmed-order auto-cancel (dry-run unless AUTO_CANCEL_MODE=live).
startAutoCancelScheduler();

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