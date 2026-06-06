import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  'https://bqwwbnlkejumkdlkjgoy.supabase.co',
  'sb_publishable_4l1oui8FaC99vXejIKvYBQ_2BHys0kA'
);

async function run() {
  const { error } = await supabase.rpc('sp_finalizar_pedido', {
    p_idpedido: 2,
    p_formapagamento: 'pix'
  });
  console.log({ error });
}
run();
