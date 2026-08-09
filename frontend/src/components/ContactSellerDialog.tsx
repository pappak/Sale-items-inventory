import { useState } from 'react'
import { X, Mail, MessageSquare, Phone } from 'lucide-react'

interface ContactSellerDialogProps {
  itemTitle?: string
  onClose: () => void
}

type Step = 'ask' | 'choose' | 'done'

export function ContactSellerDialog({ itemTitle, onClose }: ContactSellerDialogProps) {
  const [step, setStep] = useState<Step>('ask')
  const [method, setMethod] = useState<'email' | 'text' | null>(null)

  const handleYes = () => setStep('choose')
  const handleNo = () => onClose()

  const handleMethod = (m: 'email' | 'text') => {
    setMethod(m)
    setStep('done')
    if (m === 'email') {
      const subject = itemTitle ? `Inquiry: ${itemTitle}` : 'Item Inquiry'
      window.location.href = `mailto:hello@catalogia.ca?subject=${encodeURIComponent(subject)}`
    } else {
      window.location.href = 'sms:6045827612'
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm animate-fade-in"
      onClick={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      <div className="relative w-full max-w-sm rounded-2xl border border-ink-700 bg-ink-900 shadow-2xl animate-scale-in p-6">
        {/* Close */}
        <button
          onClick={onClose}
          className="absolute top-4 right-4 flex size-7 items-center justify-center rounded-lg text-ink-500 hover:text-ink-200 hover:bg-ink-800 transition-colors"
        >
          <X className="size-4" />
        </button>

        {step === 'ask' && (
          <div className="text-center space-y-5">
            <div className="flex size-14 mx-auto items-center justify-center rounded-2xl bg-teal-500/15 border border-teal-500/20">
              <Phone className="size-6 text-teal-400" />
            </div>
            <div>
              <h3 className="text-lg font-semibold text-ink-50 mb-1">Interested in this item?</h3>
              {itemTitle && (
                <p className="text-sm text-ink-400 line-clamp-1">{itemTitle}</p>
              )}
            </div>
            <p className="text-sm text-ink-300">Would you like to contact the seller?</p>
            <div className="flex gap-3">
              <button
                onClick={handleNo}
                className="flex-1 rounded-xl border border-ink-600 bg-ink-800 px-4 py-2.5 text-sm font-semibold text-ink-300 hover:bg-ink-700 hover:text-ink-100 transition-colors"
              >
                No thanks
              </button>
              <button
                onClick={handleYes}
                className="flex-1 rounded-xl bg-teal-500 px-4 py-2.5 text-sm font-semibold text-ink-950 hover:bg-teal-400 transition-colors"
              >
                Yes, contact
              </button>
            </div>
          </div>
        )}

        {step === 'choose' && (
          <div className="text-center space-y-5">
            <div>
              <h3 className="text-lg font-semibold text-ink-50 mb-1">How would you like to reach us?</h3>
              <p className="text-sm text-ink-400">Choose your preferred contact method</p>
            </div>
            <div className="space-y-3">
              <button
                onClick={() => handleMethod('text')}
                className="w-full flex items-center gap-4 rounded-xl border border-ink-600 bg-ink-800 px-4 py-3.5 text-left hover:border-teal-500/50 hover:bg-ink-750 transition-colors group"
              >
                <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-teal-500/15 border border-teal-500/20 text-teal-400 group-hover:bg-teal-500/25 transition-colors">
                  <MessageSquare className="size-5" />
                </div>
                <div>
                  <p className="text-sm font-semibold text-ink-100">Text Message</p>
                  <p className="text-xs text-ink-400">(604) 582-7612 · Text only</p>
                </div>
              </button>

              <button
                onClick={() => handleMethod('email')}
                className="w-full flex items-center gap-4 rounded-xl border border-ink-600 bg-ink-800 px-4 py-3.5 text-left hover:border-teal-500/50 hover:bg-ink-750 transition-colors group"
              >
                <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-teal-500/15 border border-teal-500/20 text-teal-400 group-hover:bg-teal-500/25 transition-colors">
                  <Mail className="size-5" />
                </div>
                <div>
                  <p className="text-sm font-semibold text-ink-100">Email</p>
                  <p className="text-xs text-ink-400">hello@catalogia.ca</p>
                </div>
              </button>
            </div>

            <button
              onClick={() => setStep('ask')}
              className="text-xs text-ink-500 hover:text-ink-300 transition-colors"
            >
              ← Back
            </button>
          </div>
        )}

        {step === 'done' && (
          <div className="text-center space-y-5">
            <div className="flex size-14 mx-auto items-center justify-center rounded-2xl bg-teal-500/15 border border-teal-500/20">
              {method === 'text'
                ? <MessageSquare className="size-6 text-teal-400" />
                : <Mail className="size-6 text-teal-400" />
              }
            </div>
            <div>
              <h3 className="text-lg font-semibold text-ink-50 mb-1">Opening {method === 'text' ? 'Messages' : 'Email'}…</h3>
              <p className="text-sm text-ink-400">
                {method === 'text'
                  ? 'A text to (604) 582-7612 should open on your device.'
                  : 'An email to hello@catalogia.ca should open in your mail app.'}
              </p>
            </div>
            <button
              onClick={onClose}
              className="w-full rounded-xl bg-ink-800 border border-ink-600 px-4 py-2.5 text-sm font-semibold text-ink-300 hover:bg-ink-700 transition-colors"
            >
              Done
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
