jest.mock('jose', () => ({
  createRemoteJWKSet: jest.fn(() => jest.fn()),
  jwtVerify: jest.fn(),
  errors: { JOSEError: class JOSEError extends Error {} },
}));

import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createRemoteJWKSet, errors, jwtVerify } from 'jose';
import { OidcTokenVerifier } from './oidc-token-verifier.service';

const ISSUER = 'https://identity.example.test/';
const AUDIENCE = 'momentia-api';
const JWKS_URI = 'https://identity.example.test/.well-known/jwks.json';

function createConfig(values: Record<string, string | undefined>): ConfigService {
  return {
    get: jest.fn((key: string) => values[key]),
  } as unknown as ConfigService;
}

describe('OidcTokenVerifier', () => {
  beforeEach(() => jest.clearAllMocks());

  it('fails closed when the identity provider is not configured', async () => {
    const verifier = new OidcTokenVerifier(createConfig({}));
    await expect(verifier.verifyAccessToken('token')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(jwtVerify).not.toHaveBeenCalled();
  });

  it('creates a remote JWKS resolver with bounded network/cache settings', () => {
    new OidcTokenVerifier(createConfig({
      OIDC_ISSUER: ISSUER,
      OIDC_AUDIENCE: AUDIENCE,
      OIDC_JWKS_URI: JWKS_URI,
    }));

    expect(createRemoteJWKSet).toHaveBeenCalledWith(new URL(JWKS_URI), {
      timeoutDuration: 5_000,
      cooldownDuration: 30_000,
      cacheMaxAge: 10 * 60_000,
    });
  });

  it('configures Firebase Authentication issuer, project audience and Google signing keys', () => {
    new OidcTokenVerifier(createConfig({ FIREBASE_PROJECT_ID: 'momentia-dev-12345' }));
    expect(createRemoteJWKSet).toHaveBeenCalledWith(
      new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'),
      { timeoutDuration: 5_000, cooldownDuration: 30_000, cacheMaxAge: 10 * 60_000 },
    );
  });

  it('validates Firebase ID tokens against the exact project issuer and audience', async () => {
    (jwtVerify as jest.Mock).mockResolvedValue({ payload: {
      iss: 'https://securetoken.google.com/momentia-dev-12345',
      sub: 'firebase-user-123', aud: 'momentia-dev-12345', exp: 2_000_000_000,
      email: 'firebase-user@example.test', email_verified: true,
    } });
    const verifier = new OidcTokenVerifier(createConfig({ FIREBASE_PROJECT_ID: 'momentia-dev-12345' }));
    await expect(verifier.verifyAccessToken('firebase-signed-id-token')).resolves.toEqual({
      issuer: 'https://securetoken.google.com/momentia-dev-12345',
      subject: 'firebase-user-123', audience: ['momentia-dev-12345'],
      email: 'firebase-user@example.test', emailVerified: true,
    });
    expect(jwtVerify).toHaveBeenCalledWith('firebase-signed-id-token', expect.any(Function), {
      issuer: 'https://securetoken.google.com/momentia-dev-12345',
      audience: 'momentia-dev-12345', algorithms: ['RS256', 'ES256'],
      requiredClaims: ['sub', 'iss', 'aud', 'exp'], clockTolerance: 5,
    });
  });

  it('accepts a verified token and returns only the minimal principal', async () => {
    (jwtVerify as jest.Mock).mockResolvedValue({
      payload: {
        iss: ISSUER,
        sub: 'external-subject-1',
        aud: [AUDIENCE],
        exp: 2_000_000_000,
        email: 'person@example.test',
        email_verified: true,
        private_claim: 'must-not-leak',
      },
    });
    const verifier = new OidcTokenVerifier(createConfig({
      OIDC_ISSUER: ISSUER,
      OIDC_AUDIENCE: AUDIENCE,
      OIDC_JWKS_URI: JWKS_URI,
    }));

    await expect(verifier.verifyAccessToken('signed-access-token')).resolves.toEqual({
      issuer: ISSUER,
      subject: 'external-subject-1',
      audience: [AUDIENCE],
      email: 'person@example.test',
      emailVerified: true,
    });
    expect(jwtVerify).toHaveBeenCalledWith('signed-access-token', expect.any(Function), {
      issuer: ISSUER,
      audience: AUDIENCE,
      algorithms: ['RS256', 'ES256'],
      requiredClaims: ['sub', 'iss', 'aud', 'exp'],
      clockTolerance: 5,
    });
  });

  it('rejects a verified-token result missing the subject or issuer claim', async () => {
    const verifier = new OidcTokenVerifier(createConfig({
      OIDC_ISSUER: ISSUER,
      OIDC_AUDIENCE: AUDIENCE,
      OIDC_JWKS_URI: JWKS_URI,
    }));
    (jwtVerify as jest.Mock).mockResolvedValue({
      payload: { aud: AUDIENCE, exp: 2_000_000_000 },
    });

    await expect(verifier.verifyAccessToken('token-with-missing-identity-claims'))
      .rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('does not treat a non-boolean email_verified claim as verified', async () => {
    const verifier = new OidcTokenVerifier(createConfig({
      OIDC_ISSUER: ISSUER,
      OIDC_AUDIENCE: AUDIENCE,
      OIDC_JWKS_URI: JWKS_URI,
    }));
    (jwtVerify as jest.Mock).mockResolvedValue({
      payload: {
        iss: ISSUER, sub: 'external-subject-2', aud: AUDIENCE,
        exp: 2_000_000_000, email: 'person@example.test', email_verified: 'true',
      },
    });

    await expect(verifier.verifyAccessToken('token-with-invalid-email-claim'))
      .resolves.toEqual({
        issuer: ISSUER,
        subject: 'external-subject-2',
        audience: [AUDIENCE],
        email: 'person@example.test',
      });
  });

  it('rejects JOSE validation errors as unauthorized', async () => {
    (jwtVerify as jest.Mock).mockRejectedValue(new errors.JOSEError('invalid signature'));
    const verifier = new OidcTokenVerifier(createConfig({
      OIDC_ISSUER: ISSUER,
      OIDC_AUDIENCE: AUDIENCE,
      OIDC_JWKS_URI: JWKS_URI,
    }));

    await expect(verifier.verifyAccessToken('bad-token')).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('reports JWKS/network failures as service unavailable, not bad credentials', async () => {
    (jwtVerify as jest.Mock).mockRejectedValue(new TypeError('network unavailable'));
    const verifier = new OidcTokenVerifier(createConfig({
      OIDC_ISSUER: ISSUER,
      OIDC_AUDIENCE: AUDIENCE,
      OIDC_JWKS_URI: JWKS_URI,
    }));

    await expect(verifier.verifyAccessToken('token')).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
