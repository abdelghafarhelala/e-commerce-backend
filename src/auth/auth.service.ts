import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService, JwtSignOptions } from '@nestjs/jwt';
import bcrypt from 'bcrypt';
import { Role } from '../users/enums/role.enum';
import { UserDocument } from '../users/schemas/user.schema';
import { UsersService } from '../users/users.service';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';

const SALT_ROUNDS = 10;

@Injectable()
export class AuthService {
  private readonly refreshSecret: string;
  private readonly refreshExpires: JwtSignOptions['expiresIn'];

  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    configService: ConfigService,
  ) {
    this.refreshSecret = configService.getOrThrow<string>('JWT_REFRESH_SECRET');
    this.refreshExpires = configService.getOrThrow('JWT_REFRESH_EXPIRES');
  }

  async register(registerDto: RegisterDto) {
    // Defense in depth: even if RegisterDto changes one day, public sign-up
    // can only ever create a normal user.
    const user = (await this.usersService.create({
      ...registerDto,
      role: Role.User,
    })) as UserDocument;
    return this.withUser(user);
  }

  async login(loginDto: LoginDto) {
    const user = await this.usersService.findByEmail(loginDto.email);
    const passwordMatches =
      user?.password != null &&
      (await bcrypt.compare(loginDto.password, user.password));
    if (!user || !passwordMatches) {
      throw new UnauthorizedException('Invalid email or password');
    }
    return this.withUser(user);
  }

  async refresh(refreshToken: string) {
    const userId = await this.verifyRefreshToken(refreshToken);
    const user = await this.usersService.findByIdWithRefreshToken(userId);
    const hashMatches =
      user?.refreshTokenHash != null &&
      (await bcrypt.compare(refreshToken, user.refreshTokenHash));
    if (!user || !hashMatches) {
      throw new UnauthorizedException('Invalid refresh token');
    }
    return this.issueTokens(user);
  }

  private async issueTokens(user: UserDocument) {
    const accessToken = await this.jwtService.signAsync({
      sub: user.id,
      email: user.email,
      role: user.role,
    });
    const refreshToken = await this.jwtService.signAsync(
      { sub: user.id },
      {
        secret: this.refreshSecret,
        expiresIn: this.refreshExpires,
      },
    );
    const refreshTokenHash = await bcrypt.hash(refreshToken, SALT_ROUNDS);
    await this.usersService.setRefreshTokenHash(user.id, refreshTokenHash);
    return { accessToken, refreshToken };
  }

  private async withUser(user: UserDocument) {
    const tokens = await this.issueTokens(user);
    return {
      ...tokens,
      user: user.toJSON(),
    };
  }

  private async verifyRefreshToken(refreshToken: string): Promise<string> {
    try {
      const payload = await this.jwtService.verifyAsync<{ sub: string }>(
        refreshToken,
        { secret: this.refreshSecret },
      );
      return payload.sub;
    } catch {
      throw new UnauthorizedException('Invalid refresh token');
    }
  }
}
