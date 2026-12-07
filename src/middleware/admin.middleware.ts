import { Request, Response, NextFunction } from 'express';
import { verifyToken } from '../config/jwt.js';
import { ApiError } from '../utils/ApiError.js';
import Admin, { IAdmin } from '../models/Admin.model.js';

interface AdminRequest extends Request {
    admin?: IAdmin;
}

export const authenticateAdmin = async (req: AdminRequest, res: Response, next: NextFunction) => {
    try {
        let token: string | undefined;

        if (req.headers.authorization?.startsWith('Bearer ')) {
            token = req.headers.authorization.replace('Bearer ', '');
        }

        if (!token && req.cookies.admin_token) {
            token = req.cookies.admin_token;
        }

        if (!token) throw new ApiError(401, 'Admin authentication required');

        const decoded: any = verifyToken(token);
        const admin = await Admin.findById(decoded.adminId);

        if (!admin || !admin.isActive) {
            throw new ApiError(401, 'Admin not found or inactive');
        }

        req.admin = admin;
        next();
    } catch (error) {
        next(error);
    }
};

/** Like authenticateAdmin, but never rejects: sets req.admin only when a valid admin token is present (LOW-25). */
export const optionalAdmin = async (req: AdminRequest, _res: Response, next: NextFunction) => {
    try {
        let token: string | undefined;
        if (req.headers.authorization?.startsWith('Bearer ')) token = req.headers.authorization.replace('Bearer ', '');
        if (!token && req.cookies?.admin_token) token = req.cookies.admin_token;
        if (token) {
            const decoded: any = verifyToken(token);
            if (decoded.adminId) {
                const admin = await Admin.findById(decoded.adminId);
                if (admin?.isActive) req.admin = admin;
            }
        }
    } catch {
        // invalid token → treated as anonymous
    }
    next();
};
