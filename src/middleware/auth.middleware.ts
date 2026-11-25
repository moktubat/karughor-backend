import { Request, Response, NextFunction } from 'express';
import { verifyToken } from '../config/jwt.js';
import { ApiError } from '../utils/ApiError.js';
import User, { IUser } from '../models/User.model.js';
import Admin from '../models/Admin.model.js';

interface AuthRequest extends Request {
    user?: IUser;
}

export const authenticate = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
        let token = req.cookies.user_token;

        if (!token && req.headers.authorization?.startsWith('Bearer ')) {
            token = req.headers.authorization.replace('Bearer ', '');
        }

        if (!token) throw new ApiError(401, 'Authentication required');

        const decoded: any = verifyToken(token);
        const user = await User.findById(decoded.userId);

        if (!user || !user.isActive) throw new ApiError(401, 'User not found or inactive');

        req.user = user;
        next();
    } catch (error) {
        next(error);
    }
};

/**
 * CRIT-01: accepts EITHER a customer or an admin session and sets req.user or
 * req.admin accordingly. Tokens are tried from the Authorization header and
 * both cookies; invalid or foreign tokens are skipped. 401 if none is valid.
 */
export const authenticateUserOrAdmin = async (req: Request, _res: Response, next: NextFunction) => {
    try {
        const candidates: string[] = [];
        if (req.headers.authorization?.startsWith('Bearer ')) candidates.push(req.headers.authorization.slice(7));
        if (req.cookies?.admin_token) candidates.push(req.cookies.admin_token);
        if (req.cookies?.user_token) candidates.push(req.cookies.user_token);

        for (const token of candidates) {
            let decoded: any;
            try {
                decoded = verifyToken(token);
            } catch {
                continue;
            }
            if (decoded.adminId) {
                const admin = await Admin.findById(decoded.adminId);
                if (admin?.isActive) {
                    (req as any).admin = admin;
                    return next();
                }
            } else if (decoded.userId) {
                const user = await User.findById(decoded.userId);
                if (user?.isActive) {
                    (req as any).user = user;
                    return next();
                }
            }
        }
        throw new ApiError(401, 'Authentication required');
    } catch (error) {
        next(error);
    }
};
