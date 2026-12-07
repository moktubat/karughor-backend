import { Request, Response, NextFunction } from 'express';
import Settings from '../models/Settings.model.js';
import { successResponse } from '../utils/ApiResponse.js';

// Get settings
export const getSettings = async (req: Request, res: Response, next: NextFunction) => {
    try {
        let settings = await Settings.findOne();

        if (!settings) {
            settings = await Settings.create({});
        }

        // LOW-25: visitors only need what the storefront shows or enforces.
        // The full document (auto-cancel, updatedBy, timestamps) is for admins.
        if (!(req as any).admin) {
            const { codEnabled, maxCodAmount, insideDhakaCharge, outsideDhakaCharge, taxPercentage } = settings;
            return successResponse(res, { settings: { codEnabled, maxCodAmount, insideDhakaCharge, outsideDhakaCharge, taxPercentage } });
        }
        successResponse(res, { settings });
    } catch (error) {
        next(error);
    }
};

// Update settings
export const updateSettings = async (req: Request, res: Response, next: NextFunction) => {
    try {
        let settings = await Settings.findOne();

        if (!settings) {
            settings = new Settings(req.body);
        } else {
            Object.assign(settings, req.body);
        }

        settings.updatedBy = (req as any).admin._id;
        await settings.save();

        successResponse(res, { settings }, 'Settings updated successfully');
    } catch (error) {
        next(error);
    }
};
