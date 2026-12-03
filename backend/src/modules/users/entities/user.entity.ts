import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  UpdateDateColumn,
  OneToMany,
} from 'typeorm';
import { UserRole } from '../../../common/enums/user-role.enum';
import { Sale } from '../../sales/entities/sale.entity';
import { Commission } from '../../commissions/entities/commission.entity';
import { AuditLog } from '../../audit/entities/audit-log.entity';

@Entity('users')
export class User {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ length: 255 })
  name: string;

  @Column({ unique: true, length: 255 })
  email: string;

  // Fora do SELECT por padrão: quem precisa comparar a senha pede o hash explicitamente (ver
  // UsersService). Vale também para a relação carregada por outra entidade (technician etc.).
  @Column({ select: false })
  password: string;

  @Column({
    type: 'varchar',
    default: UserRole.TECNICO,
  })
  role: UserRole;

  @Column({ default: true })
  active: boolean;

  @Column({ name: 'failed_login_attempts', type: 'int', default: 0 })
  failedLoginAttempts: number;

  @Column({ name: 'locked_until', type: 'timestamp', nullable: true })
  lockedUntil: Date;

  @Column({ name: 'last_login_at', type: 'timestamp', nullable: true })
  lastLoginAt: Date;

  @Column({ type: 'text', nullable: true })
  observations: string;

  @Column({ type: 'jsonb', nullable: true })
  permissions: string[];

  @DeleteDateColumn({ name: 'archived_at', type: 'timestamp', nullable: true })
  archivedAt: Date;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;

  // Relations
  @OneToMany(() => Sale, (sale) => sale.technician)
  sales: Sale[];

  @OneToMany(() => Commission, (commission) => commission.technician)
  commissions: Commission[];

  @OneToMany(() => AuditLog, (log) => log.user)
  auditLogs: AuditLog[];

  // Cobre o objeto que ainda tem o hash em memória (retorno de save() na criação ou na troca de
  // senha): ele nunca entra em nenhum JSON, seja resposta da API ou coluna jsonb.
  toJSON() {
    const { password, ...safe } = this;
    return safe;
  }
}
