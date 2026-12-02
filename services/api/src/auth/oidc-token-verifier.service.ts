import { Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createRemoteJWKSet, jwtVerify, errors, JWTPayload } from 'jose';
import type { OidcPrincipal } from './auth.types';

@Injectable()
export class OidcTokenVerifier {
  private readonly issuer: string;
  private readonly audience: string;
  private readonly jwks?: ReturnType<typeof createRemoteJWKSet>;

  constructor(config: ConfigService) {
    const firebaseProjectId = config.get<string>('FIREBASE_PROJECT_ID') ?? '';
    this.issuer = firebaseProjectId
      ? `https://securetoken.google.com/${firebaseProjectId}`
      : config.get<string>('OIDC_ISSUER') ?? '';
    this.audience = firebaseProjectId
      ? firebaseProjectId
      : config.get<string>('OIDC_AUDIENCE') ?? '';
    const jwksUri = firebaseProjectId
      ? 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'
      : config.get<string>('OIDC_JWKS_URI');
    if (!this.issuer || !this.audience || !jwksUri) return;
    this.jwks = createRemoteJWKSet(new URL(jwksUri), {
      timeoutDuration: 5_000,
      cooldownDuration: 30_000,
      cacheMaxAge: 10 * 60_000,
    });
  }

  async verifyAccessToken(token: string): Promise<OidcPrincipal> {
    if (!this.jwks) throw new ServiceUnavailableException('OIDC identity provider is not configured.');
    try {
      const { payload } = await jwtVerify(token, this.jwks, {
        issuer: this.issuer,
        audience: this.audience,
        algorithms: ['RS256', 'ES256'],
        requiredClaims: ['sub', 'iss', 'aud', 'exp'],
        clockTolerance: 5,
      });
      if (!payload.sub || !payload.iss) {
        throw new UnauthorizedException('Token is missing required identity claims.');
      }
      return {
        issuer: payload.iss,
        subject: payload.sub,
        audience: normalizeAudience(payload.aud),
        ...(typeof payload.email === 'string' ? { email: payload.email } : {}),
        ...(typeof payload.email_verified === 'boolean' ? { emailVerified: payload.email_verified } : {}),
      };
    } catch (error) {
      if (error instanceof UnauthorizedException) throw error;
      // JOSE validation failures mean the presented token cannot be trusted.
      if (error instanceof errors.JOSEError) {
        throw new UnauthorizedException('Bearer token is invalid or expired.');
      }
      // Network, timeout, or JWKS availability failures are infrastructure errors,
      // not evidence that the user's credentials are invalid.
      throw new ServiceUnavailableException('OIDC verification service is temporarily unavailable.');
    }
  }
}

function normalizeAudience(aud: JWTPayload['aud']): string[] {
  if (typeof aud === 'string') return [aud];
  return Array.isArray(aud) ? aud : [];
}
