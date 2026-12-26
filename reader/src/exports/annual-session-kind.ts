// Only ordinary conversations belong in the letter. Use the same rule for
// the ranking worker and for the list handed to the material writer.
const serviceAccounts = new Set([
  'filehelper', 'weixin', 'brandsessionholder', 'brandservicesessionholder', 'fmessage',
  'helper_entry', 'floatbottle', 'medianote', 'newsapp', 'notification_messages',
  'qmessage', 'qqmail', 'weixinreminder',
])

export function annualSessionKind(id: string): 'private' | 'group' | undefined {
  if (typeof id !== 'string' || !/^[\w.-]{1,184}(?:@chatroom|@openim)?$/u.test(id) ||
      id === '.' || id === '..' || id.startsWith('fake_') || id.startsWith('gh_') || serviceAccounts.has(id)) return
  return id.endsWith('@chatroom') ? 'group' : 'private'
}
