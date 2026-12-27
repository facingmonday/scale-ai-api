/**
 * @openapi
 * /v1/platform/teachers:
 *   get:
 *     tags: [Platform]
 *     summary: List current workspace schools with active and suspended teachers, pending invitations and seat availability
 *     security: [{ BearerAuth: [] }]
 *     responses:
 *       200: { description: Teacher directory grouped by school }
 *       403: { description: Allowlisted account and MFA required }
 * /v1/platform/organizations:
 *   get:
 *     tags: [Platform]
 *     summary: List active workspace schools, staff counts, enrollments and prepaid balances
 *     security: [{ BearerAuth: [] }]
 *     responses:
 *       200: { description: Schools available to the verified platform administrator }
 *       403: { description: Allowlisted account and MFA required }
 *   post:
 *     tags: [Platform]
 *     summary: Create a private school with starter templates
 *     security: [{ BearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, fundingMode]
 *             properties:
 *               name: { type: string }
 *               fundingMode: { type: string, enum: [shared, professor, student] }
 *     responses:
 *       200: { description: Created school }
 * /v1/platform/organizations/{id}:
 *   parameters:
 *     - { in: path, name: id, required: true, schema: { type: string } }
 *   get:
 *     tags: [Platform]
 *     summary: Inspect teachers, pending invitations, classrooms and seat pools
 *     security: [{ BearerAuth: [] }]
 *     responses:
 *       200: { description: School details }
 *   patch:
 *     tags: [Platform]
 *     summary: Update name and fundingMode for future classrooms
 *     security: [{ BearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, fundingMode]
 *             properties:
 *               name: { type: string }
 *               fundingMode: { type: string, enum: [shared, professor, student] }
 *     responses:
 *       200: { description: Updated school }
 * /v1/platform/organizations/{id}/invitations:
 *   post:
 *     tags: [Platform]
 *     summary: Invite an instructor by email
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email]
 *             properties:
 *               email: { type: string, format: email }
 *     responses:
 *       200: { description: Invited }
 *       409: { description: Already invited or a teacher at this school }
 * /v1/platform/organizations/{id}/invitations/{invitationId}:
 *   delete:
 *     tags: [Platform]
 *     summary: Cancel or resend a pending teacher invitation
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *       - { in: path, name: invitationId, required: true, schema: { type: string } }
 *       - { in: query, name: resend, schema: { type: boolean } }
 *     responses:
 *       200: { description: Invitation revoked or reissued }
 * /v1/platform/organizations/{id}/teachers/{teacherId}:
 *   patch:
 *     tags: [Platform]
 *     summary: Suspend or restore teaching access at this school while preserving assignments
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *       - { in: path, name: teacherId, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [suspended]
 *             properties:
 *               suspended: { type: boolean }
 *     responses:
 *       200: { description: Current suspension state }
 *       403: { description: Platform administrator and approved school teacher required }
 *   delete:
 *     tags: [Platform]
 *     summary: Revoke membership and teaching assignments after ownership transfers
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *       - { in: path, name: teacherId, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: Revoked }
 *       409: { description: Transfer owned classrooms first }
 * /v1/platform/organizations/{id}/credits:
 *   get:
 *     tags: [Platform]
 *     summary: View a seat balance and its complimentary grant history including reversals
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *       - { in: query, name: teacherId, description: Omit for the shared school balance, schema: { type: string } }
 *     responses:
 *       200: { description: Seat availability and administrative credits for this balance }
 *   post:
 *     tags: [Platform]
 *     summary: Issue a prepaid seat credit once per reference for this school
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [quantity, referenceId]
 *             properties:
 *               quantity: { type: integer, minimum: 1 }
 *               referenceId: { type: string }
 *               teacherId: { type: string, description: Required for professor balances }
 *     responses:
 *       200: { description: Credit result and new total }
 *       409: { description: Conflicting reference or inactive mode }
 * /v1/platform/organizations/{id}/credits/{creditId}:
 *   delete:
 *     tags: [Platform]
 *     summary: Reverse a full complimentary grant once and retain the credit record
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string } }
 *       - { in: path, name: creditId, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: Reversed or already reversed }
 *       404: { description: No such platform grant at this school }
 *       409: { description: Balance inactive or insufficient unused and unreserved seats }
 * /v1/platform/events:
 *   get:
 *     tags: [Platform]
 *     summary: Review the 150 most recent administrative requests
 *     security: [{ BearerAuth: [] }]
 *     responses:
 *       200: { description: Activity list }
 * /v1/admin/class/{classroomId}/teachers:
 *   get:
 *     tags: [Classrooms]
 *     summary: List approved school teachers and current assignments as owner or platform administrator
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: classroomId, required: true, schema: { type: string } }
 *     responses:
 *       200: { description: Teachers and assignment IDs }
 * /v1/admin/class/{classroomId}/teachers/{teacherId}:
 *   parameters:
 *     - { in: path, name: classroomId, required: true, schema: { type: string } }
 *     - { in: path, name: teacherId, required: true, schema: { type: string } }
 *   put:
 *     tags: [Classrooms]
 *     summary: Assign a co-teacher or transfer ownership as platform administrator
 *     security: [{ BearerAuth: [] }]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               owner: { type: boolean, default: false }
 *     responses:
 *       200: { description: Assigned }
 *   delete:
 *     tags: [Classrooms]
 *     summary: Remove a co-teacher
 *     security: [{ BearerAuth: [] }]
 *     responses:
 *       200: { description: Removed }
 */
