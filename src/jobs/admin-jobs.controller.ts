import { getQueueToken } from '@nestjs/bullmq';
import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Job, Queue } from 'bullmq';
import { AuditService } from '../audit/audit.service';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ApiException } from '../common/errors/api-exception';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { Role } from '../users/enums/role.enum';
import { FailedJobsQueryDto } from './dto/failed-jobs-query.dto';
import { ALL_QUEUES, type QueueName } from './queues';

/** The newest of each queue. More than this is one big problem, not a list. */
const MOST_FAILED = 1000;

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
  constructor(
    private readonly moduleRef: ModuleRef,
    private readonly audit: AuditService,
  ) {}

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
  async failed(@Query() query: FailedJobsQueryDto) {
    const { page = 1, limit = 20 } = query;
    const jobs = await this.findFailed(query.search, query.queue);
    return {
      data: jobs.slice((page - 1) * limit, page * limit).map(view),
      page,
      totalPages: Math.ceil(jobs.length / limit) || 1,
    };
  }

  /** For the tabs: how many of each kind the search finds. */
  @Get('failed/counts')
  async failedCounts(@Query() { search }: FailedJobsQueryDto) {
    const jobs = await this.findFailed(search);
    return {
      total: jobs.length,
      byQueue: Object.fromEntries(
        ALL_QUEUES.map((name) => [
          name,
          jobs.filter(({ queueName }) => queueName === name).length,
        ]),
      ),
    };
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
    const job = await this.failedJob(queue, id);
    const error = job.failedReason; // a retry clears it
    await job.retry('failed', { resetAttemptsMade: true });
    await this.record('job.retry', job, error);
    return view(job);
  }

  /** "I have seen it, and it doesn't matter": a retry would not help. */
  @Delete(':queue/:id')
  @ResponseMessage('job removed')
  async remove(@Param('queue') queue: string, @Param('id') id: string) {
    const job = await this.failedJob(queue, id);
    await job.remove();
    await this.record('job.delete', job, job.failedReason);
    return { deleted: true, queue: job.queueName, id: job.id };
  }

  /** Redis has no part in a MongoDB transaction: the line comes after. */
  private record(action: string, job: Job, error: string) {
    const { template } = job.data as { template?: string };
    return this.audit.record(
      {
        action,
        target: { kind: 'job', id: `${job.queueName}/${job.id}` },
        changes: { name: template ?? job.name, error },
      },
      null,
    );
  }

  private async findFailed(search?: string, only?: QueueName): Promise<Job[]> {
    const jobs = await Promise.all(
      ALL_QUEUES.filter((name) => !only || name === only).map((name) =>
        this.queue(name).getFailed(0, MOST_FAILED - 1),
      ),
    );
    const text = search?.toLowerCase();
    return jobs
      .flat()
      .filter(
        ({ name, data, failedReason }) =>
          !text ||
          [name, JSON.stringify(data), failedReason]
            .join(' ')
            .toLowerCase()
            .includes(text),
      )
      .sort((a, b) => (b.finishedOn ?? 0) - (a.finishedOn ?? 0));
  }

  private async failedJob(queue: string, id: string): Promise<Job> {
    const job = await this.job(queue, id);
    if (!(await job.isFailed())) {
      throw new ApiException(
        HttpStatus.CONFLICT,
        'JOB_NOT_FAILED',
        'Only failed jobs can be retried or removed',
        { state: await job.getState() },
      );
    }
    return job;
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
