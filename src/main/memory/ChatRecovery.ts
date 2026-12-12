import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { chatScopeIdSchema, deriveConversationTitle, type ChatConversation, type ChatMessage } from '@shared/chat'
import { legacyConversationId, type SqliteStorage } from './SqliteStorage'

const id = z.string().regex(/^[a-zA-Z0-9_-]+$/)
const conversationSchema = z.looseObject({
  id, scopeId: chatScopeIdSchema, title: z.string(), createdAt: z.number(), updatedAt: z.number(),
  messageCount: z.number(), pinned: z.boolean().optional(), archived: z.boolean().optional(),
  projectId: id.optional(), lastMessagePreview: z.string().optional(), lastModel: z.string().optional()
})
const messageSchema = z.looseObject({
  id, scopeId: chatScopeIdSchema, conversationId: id.optional(), createdAt: z.number(),
  content: z.string(), role: z.enum(['user', 'assistant']), model: z.string().optional(),
  status: z.enum(['streaming', 'complete', 'cancelled', 'error']).default('complete')
})

/** Validate the whole batch before writing. Keep the source intact if reading or committing fails. */
export function recoverChatFiles(directory: string, sqlite: SqliteStorage): void {
  if (!existsSync(directory)) return
  try {
    const files = readdirSync(directory).filter((file) => file.endsWith('.json')).sort()
    if (!files.length) return
    const read = (name: string) => JSON.parse(readFileSync(join(directory, name), 'utf8'))
    const conversations = new Map<string, ChatConversation>()
    if (files.includes('conversations.json')) {
      for (const conversation of conversationSchema.array().parse(read('conversations.json'))) {
        conversations.set(conversation.id, conversation)
      }
    }
    const messages: ChatMessage[] = []
    for (const file of files) {
      if (file === 'conversations.json') continue
      const scopeId = chatScopeIdSchema.parse(file.slice(0, -5))
      for (const message of messageSchema.array().parse(read(file))) {
        const conversationId = message.conversationId ?? legacyConversationId(scopeId)
        if (message.scopeId !== scopeId) throw new Error('Mismatched chat file scope')
        const existing = conversations.get(conversationId)
        if (existing && existing.scopeId !== scopeId) throw new Error('Mismatched chat conversation scope')
        if (!existing) {
          conversations.set(conversationId, {
            id: conversationId, scopeId, title: deriveConversationTitle(message.content) || 'Conversation',
            createdAt: message.createdAt, updatedAt: message.createdAt, messageCount: 0
          })
        }
        messages.push({ ...message, conversationId })
      }
    }
    sqlite.importChats([...conversations.values()], messages)
    // A later fallback session must start fresh, without resurrecting deleted threads.
    renameSync(directory, `${directory}-recovered-${randomUUID()}`)
  } catch (error) {
    console.error('Could not finish chat recovery. Original JSON files retained.', error)
  }
}
