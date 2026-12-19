import type { Role } from '../modules/users/user.model';
import type { TokenAudience } from '../modules/auth/refreshToken.model';

declare global {
  namespace Express {
    interface Request {
      /** Set by the authenticate middleware */
      auth?: {
        userId: string;
        role: Role;
        audience: TokenAudience;
      };
      /** Raw JSON body, kept only for /payments webhooks (signature checks) */
      rawBody?: Buffer;
    }
  }
}

export {};
