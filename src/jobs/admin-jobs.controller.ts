import { getQueueToken } from '@nestjs/bullmq';
import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Job, Queue } from 'bullmq';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ApiException } from '../common/errors/api-exception';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { Role } from '../users/enums/role.enum';
import { ALL_QUEUES, type QueueName } from './queues';

const view = (job: Job) => ({
  queue: job.queueName,
  id: job.id,
  name: job.name,
  data: job.data as unknown,
  attemptsMade: job.attemptsMade,
  failedReason: job.failedReason,
  failedAt: job.finishedOn ? new Date(job.finishedOn) : null,
  createdAt: new Date(job.timestamp),
});

/** "Is the worker keeping up?" and the dead letters, for the admin dashboard. */
@ApiTags('admin jobs')
@ApiBearerAuth()
@Controller('admin/jobs')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.Admin)
export class AdminJobsController {
  constructor(private readonly moduleRef: ModuleRef) {}

  /** Counts per queue. A growing `waiting` = the workers are down or too slow. */
  @Get()
  async counts() {
    return Promise.all(
      ALL_QUEUES.map(async (name) => ({
        queue: name,
        ...(await this.queue(name).getJobCounts(
          'waiting',
          'active',
          'delayed',
          'failed',
          'completed',
        )),
      })),
    );
  }

  /** Dead letters: jobs that used up their attempts, newest first. */
  @Get('failed')
  async failed() {
    const jobs = await Promise.all(
      ALL_QUEUES.map((name) => this.queue(name).getFailed(0, 99)),
    );
    return jobs
      .flat()
      .sort((a, b) => (b.finishedOn ?? 0) - (a.finishedOn ?? 0))
      .map(view);
  }

  @Get(':queue/:id')
  async one(@Param('queue') queue: string, @Param('id') id: string) {
    return view(await this.job(queue, id));
  }

  /** Runs a dead letter again (fresh attempts) once the cause is fixed. */
  @Post(':queue/:id/retry')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('job queued again')
  async retry(@Param('queue') queue: string, @Param('id') id: string) {
    const job = await this.job(queue, id);
    if (!(await job.isFailed())) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'JOB_NOT_FAILED',
        'Only failed jobs can be retried',
        { state: await job.getState() },
      );
    }
    await job.retry('failed', { resetAttemptsMade: true });
    return view(job);
  }

  private queue(name: QueueName): Queue {
    return this.moduleRef.get<Queue>(getQueueToken(name), { strict: false });
  }

  private async job(queue: string, id: string): Promise<Job> {
    if (!(ALL_QUEUES as readonly string[]).includes(queue)) {
      throw new NotFoundException(`Unknown queue "${queue}"`);
    }
    const job = await this.queue(queue as QueueName).getJob(id);
    if (!job) {
      throw new NotFoundException('Job not found');
    }
    return job;
  }
}
