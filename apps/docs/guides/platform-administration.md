# School and classroom administration

Open **Platform administration** from the user menu or go to `/platform` in the SCALE web app. Only a designated account signed in with both factors can use the console. Each administrator uses their own account.

## Teacher Management

Open **Platform administration → Teacher Management** (`/platform?teachers`). Search by name, email or institution. Each row represents one school membership or pending invitation. A teacher at two institutions has two rows. The directory only shows schools in the current workspace. Migrated teachers keep their existing sign-in and school affiliations. They can select their school without accepting another invitation. Invite new teachers using the steps below.

1. Choose **Invite teacher**. Enter the teacher's email and select an institution or create one with its funding policy. If the school was created but the invitation failed, retry with that school selected.
2. Clerk emails the teacher. They must accept with the invited address before creating classrooms. Teachers can create unlimited classrooms. To replace or withdraw a pending link, choose **Pending → Manage** and then **Resend** or **Cancel invitation**. Resending cancels the old link first.
3. Choose **Manage** on an active teacher to invite them to another institution or to edit the school's name and funding for new classrooms. Changing an institution's settings affects everyone there.
4. Choose **Suspend access** to pause access at that institution while preserving classroom assignments and seats. **Restore access** reactivates the membership. For permanent removal, use **Manage assignments** to transfer all owned classrooms first. **Revoke access** removes membership and co-teaching assignments at this school. Returning requires a new invitation.

### Complimentary student seats

Select the available seat count or use **Manage → Manage seats**. Check the recipient before confirming. A shared count repeats across the school's rows and represents a single balance. Professor seats belong to a specific teacher at that institution. Student-paid classrooms always require their own passes.

Enter a quantity, choose **Review grant** and check the balance before selecting **Confirm grant**. Keep the generated reference for retries. The balance shows available, reserved, used and total seats. Under **Grant history**, **Reverse** undoes a full administrative grant if enough seats remain unused and unreserved. The record stays in history. Purchased seats are excluded from the list. **View history** remains available for existing balances when a teacher is suspended or the school no longer uses that funding mode. New grants are disabled for those balances.

## Set up a school

1. Choose **Add a school** once per university. Give a second university its own school, even if it has only one professor.
2. Choose the funding policy for new classrooms. Review it before creating sections.
3. Send each teacher an invitation from that school's page. Pending invitations can be resent or canceled. An instructor must accept using the invited email address. A school email domain alone grants no teaching rights.
4. The teacher can now create classes. To create one on their behalf, choose the owner and enter the name in the console. Open the new classroom and review [semester setup](./semester-setup).
5. Share the private classroom link with students. Require a matching roster entry if the course needs restricted enrollment. Each student must sign in.

## Funding

| School setting | Who manages prepaid seats | What happens on enrollment |
| --- | --- | --- |
| Shared school seats | Every approved teacher there and the platform administrator | Use a matching reservation, then a free school seat, then student payment. |
| Professor balances | Each professor manages their own balance. The administrator selects a professor. | Use the classroom owner's reservation or free seat, then student payment. Co-teachers' seats stay separate. |
| Student payments only | No prepaid purchases for these classes | Students buy a pass for this classroom. |

An eligible existing pass takes precedence. Changing the school setting affects **future classrooms only**. Older classes keep their mode. Under **Seats and payments**, choose the appropriate balance to buy or reserve seats. For a manual credit, enter a positive quantity and a unique reference for this school. Reuse the same reference and quantity for a retry. Keep student information out of references.

## Teachers and support

Teachers see classes they own or co-teach. An owner can assign or remove co-teachers in **Classroom → Preferences → Teaching team**. An administrator can also use **Teachers** on the classroom row. Choose from approved teachers at that school. Co-teachers can work with the roster, assignments, grades and classroom files. Only the owner or administrator can change the teaching team or delete the class.

**Make owner** transfers ownership and removes the former owner's assignment. Add them back as a co-teacher if needed. Transfer all owned classes before revoking a teacher's access. Existing seats stay charged to their original pool until released. Future enrollments in professor-funded classes draw from the new owner's balance.

Use **Open classroom** for direct access to the teacher workspace, including student records and grading. The support banner identifies the school. Changes take effect immediately under your account. Choose **Exit support** to return to the school. Use **Closure** to review deadlines, close or reopen the classroom. **Activity** shows the latest 150 administrative requests and their outcomes.
