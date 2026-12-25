import Modal from './Modal.jsx';
import Icon from './Icon.jsx';

function issueLabel(issueType) {
  if (issueType === 'misspelling') return 'Ortografia';
  if (issueType === 'grammar') return 'Gramática';
  if (issueType === 'typographical') return 'Digitação';
  return 'Estilo';
}

export default function TextReviewModal({ review, onApply, onClose }) {
  if (!review) return null;

  return (
    <Modal
      title="Revisão do texto"
      subtitle="Confira cada apontamento. Nada é alterado até você escolher uma sugestão."
      icon="check"
      size="modal-lg"
      onClose={onClose}
      footer={
        <>
          <span className="small muted" style={{ marginRight: 'auto' }}>
            Revisão feita pelo LanguageTool · somente a seção ativa foi enviada.
          </span>
          <button className="btn btn-ghost" onClick={onClose}>
            Fechar
          </button>
        </>
      }
    >
      {review.matches.length ? (
        <div className="text-review-list">
          {review.matches.map((match) => (
            <article className="text-review-match" key={match.id}>
              <div className="text-review-labels">
                <span>{issueLabel(match.rule?.issueType)}</span>
                {match.rule?.category ? <span>{match.rule.category}</span> : null}
              </div>
              <p className="text-review-message">{match.message}</p>
              {match.original ? (
                <p className="text-review-original">
                  No texto: <q>{match.original}</q>
                </p>
              ) : null}
              {match.replacements.length ? (
                <div className="text-review-options">
                  {match.replacements.map((replacement, index) => (
                    <button
                      className="btn btn-sm"
                      key={`${match.id}-${index}`}
                      onClick={() => onApply(match, replacement.value)}
                    >
                      <Icon name="check" size={13} />
                      {replacement.value || 'Remover trecho'}
                    </button>
                  ))}
                </div>
              ) : (
                <span className="small muted">Sem sugestão automática para este apontamento.</span>
              )}
            </article>
          ))}
        </div>
      ) : (
        <div className="note-callout">
          <strong>Não encontrei sugestões nesta seção.</strong>
          <p>Isso não garante que o texto esteja perfeito; confira também o contexto e o sentido.</p>
        </div>
      )}
    </Modal>
  );
}
