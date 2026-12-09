import { UnauthorizedException } from '@nestjs/common';
import bcrypt from 'bcrypt';
import { Role } from '../generated/prisma/enums.js';
import { AuthService } from './auth.service.js';

function setup() {
  const prisma = {
    user: {
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockImplementation(({ data }) =>
        Promise.resolve({ id: 'u1', name: data.name, email: data.email, role: data.role, isActive: true }),
      ),
    },
  };
  const jwt = { signAsync: vi.fn().mockResolvedValue('token') };
  return { prisma, jwt, service: new AuthService(prisma as never, jwt as never) };
}

describe('AuthService', () => {
  it('public registration always creates a CASHIER, even if a role is smuggled in', async () => {
    const { prisma, service } = setup();
    await service.register({ name: 'Eve', email: 'eve@example.com', password: 'password123', role: 'OWNER' } as never);
    expect(prisma.user.create.mock.calls[0][0].data.role).toBe(Role.CASHIER);
  });

  it('stores a bcrypt hash, never the password', async () => {
    const { prisma, service } = setup();
    await service.register({ name: 'Ann', email: 'ann@example.com', password: 'password123' });
    const { passwordHash } = prisma.user.create.mock.calls[0][0].data;
    expect(passwordHash).not.toContain('password123');
    expect(await bcrypt.compare('password123', passwordHash)).toBe(true);
  });

  it('rejects an unknown email with the same message as a wrong password', async () => {
    const { service } = setup();
    await expect(service.login({ email: 'nobody@example.com', password: 'x' })).rejects.toThrow(
      new UnauthorizedException('Email or password is incorrect'),
    );
  });

  it('rejects a deactivated user', async () => {
    const { prisma, service } = setup();
    prisma.user.findUnique.mockResolvedValue({
      id: 'u1', name: 'A', email: 'a@example.com', role: Role.CASHIER, isActive: false,
      passwordHash: await bcrypt.hash('password123', 4),
    });
    await expect(service.login({ email: 'a@example.com', password: 'password123' })).rejects.toThrow(UnauthorizedException);
  });

  it('issues a token for valid credentials', async () => {
    const { prisma, service } = setup();
    prisma.user.findUnique.mockResolvedValue({
      id: 'u1', name: 'A', email: 'a@example.com', role: Role.MANAGER, isActive: true,
      passwordHash: await bcrypt.hash('password123', 4),
    });
    const res = await service.login({ email: 'a@example.com', password: 'password123' });
    expect(res.accessToken).toBe('token');
    expect(res.user).not.toHaveProperty('passwordHash');
  });
});
