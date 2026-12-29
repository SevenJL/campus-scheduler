import type { Lesson, Student } from '@campus/contracts'

// Both sources refer to lessons in the student's own department. A selected
// class lesson counts only once in the timetable and in the room head count.
export function attends(student: Student | undefined, lesson: Lesson) {
  return !!student && (!!student.group && lesson.groups.includes(student.group)
    || student.lessons.includes(lesson.id))
}
