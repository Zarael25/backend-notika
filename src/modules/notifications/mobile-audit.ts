import { HttpException } from '@nestjs/common';
import type { DatabaseService } from '../../database/database.service';
import type { AuthService } from '../auth/auth.service';
import { record } from '../audit/record';

type Actor=Awaited<ReturnType<AuthService['authenticate']>>;

// Audit a verified identity only. Never copy request data, foreign IDs or provider errors.
export async function mobileFailure(db:DatabaseService,actor:Actor,action:string,error:unknown){
  const status=error instanceof HttpException?error.getStatus():500;
  await record(db,{actorUserId:actor.user._id,actorRole:actor.scope.systemRole??'student',action,
    target:{collection:'users',documentId:actor.user._id},
    status:[401,403,404].includes(status)?'denied':'failed'});
}
