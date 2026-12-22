/** Safe to use anywhere (the proxy too): how a student's login is told apart from staff and parents. */
export const STUDENT_EMAIL_DOMAIN = "students.tapinsafe.app";
export const studentEmail = (studentId: string) => `${studentId}@${STUDENT_EMAIL_DOMAIN}`;
export const isStudentEmail = (email: string | null | undefined) => !!email && email.toLowerCase().endsWith(`@${STUDENT_EMAIL_DOMAIN}`);
