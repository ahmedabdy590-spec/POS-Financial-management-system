import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Role } from '../generated/prisma/enums.js';
import { RolesGuard } from './guards.js';

function contextFor(user?: { role: Role }): ExecutionContext {
  return {
    getHandler: () => () => undefined,
    getClass: () => class {},
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
}

describe('RolesGuard', () => {
  const reflector = new Reflector();
  const guard = new RolesGuard(reflector);

  afterEach(() => vi.restoreAllMocks());

  it('allows any signed-in user when the route has no @Roles', () => {
    vi.spyOn(reflector, 'getAllAndOverride').mockReturnValue(undefined);
    expect(guard.canActivate(contextFor({ role: Role.CASHIER }))).toBe(true);
  });

  it('allows a listed role', () => {
    vi.spyOn(reflector, 'getAllAndOverride').mockReturnValue([Role.OWNER, Role.MANAGER]);
    expect(guard.canActivate(contextFor({ role: Role.MANAGER }))).toBe(true);
  });

  it('blocks a cashier from a manager route', () => {
    vi.spyOn(reflector, 'getAllAndOverride').mockReturnValue([Role.OWNER, Role.MANAGER]);
    expect(() => guard.canActivate(contextFor({ role: Role.CASHIER }))).toThrow(ForbiddenException);
  });

  it('blocks a request with no user', () => {
    vi.spyOn(reflector, 'getAllAndOverride').mockReturnValue([Role.OWNER]);
    expect(() => guard.canActivate(contextFor(undefined))).toThrow(ForbiddenException);
  });
});
