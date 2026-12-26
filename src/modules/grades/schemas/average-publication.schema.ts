import { defineSchema } from '../../../database/define-schema';
import { date, points, integer, ref, id, period, versionList } from '../../../database/fields';

const seat = ref('classEnrollments');

export const averagePublicationSchema = defineSchema('averagePublications', {...period,categoryId:id,classEnrollmentId:seat,version:integer,score:integer,
    maxPoints:points,gradeVersions:versionList,publishedAt:date,supersededAt:Date}, (d, requireRule) => {
  requireRule(d.score<=d.maxPoints,'score');
});
