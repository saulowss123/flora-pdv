-- 1. Desabilita o Row Level Security para todas as tabelas, permitindo que a API Node.js acesse os dados
ALTER TABLE public.funcionarios DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.categorias DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.produtos DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.pedidos DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.itenspedido DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.entradaestoque DISABLE ROW LEVEL SECURITY;

-- 2. Insere o usuário Admin (se não existir, usamos DO NOTHING ou tratamento para unik)
INSERT INTO public.funcionarios (nome, email, senha, cargo, ativo) 
VALUES ('Super Admin', 'admin@gmail.com', 'admin123', 'administrador', true)
ON CONFLICT (email) DO NOTHING;
